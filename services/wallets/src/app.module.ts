import { AuthModule } from "@crash/auth";
import { RealTimeDbModule } from "@crash/real-time-db";
import { Module, type Provider } from "@nestjs/common";

import { CreateWalletService } from "./application/services/create-wallet/create-wallet.service";
import { ExternalCreateWalletService } from "./application/services/create-wallet/external-create-wallet.service";
import { DepositService } from "./application/services/deposit/deposit.service";
import { ExternalDepositService } from "./application/services/deposit/external-deposit.service";
import { ExternalGetMyWalletService } from "./application/services/get-my-wallet/external-get-my-wallet.service";
import { GetMyWalletService } from "./application/services/get-my-wallet/get-my-wallet.service";
import { ExternalReserveFundsService } from "./application/services/reserve-funds/external-reserve-funds.service";
import { ReserveFundsService } from "./application/services/reserve-funds/reserve-funds.service";
import { ExternalSettleCashedOutService } from "./application/services/settle-cashed-out/external-settle-cashed-out.service";
import { SettleCashedOutService } from "./application/services/settle-cashed-out/settle-cashed-out.service";
import { ExternalSettleCrashedService } from "./application/services/settle-crashed/external-settle-crashed.service";
import { SettleCrashedService } from "./application/services/settle-crashed/settle-crashed.service";
import { ExternalWithdrawService } from "./application/services/withdraw/external-withdraw.service";
import { WithdrawService } from "./application/services/withdraw/withdraw.service";
import { OperationMapper } from "./infrastructure/database/mappers/operation.mapper";
import { ReserveMapper } from "./infrastructure/database/mappers/reserve.mapper";
import { WalletMapper } from "./infrastructure/database/mappers/wallet.mapper";
import { PrismaService } from "./infrastructure/database/prisma.service";
import { PrismaWalletRepository } from "./infrastructure/database/repositories/prisma.wallet.repository";
import { WALLET_REPOSITORY } from "./infrastructure/database/repositories/wallet.repository";
import { BetPlacedDomainHandler } from "./infrastructure/handlers/bet-placed.domain-handler";
import { CashedOutDomainHandler } from "./infrastructure/handlers/cashed-out.domain-handler";
import { CrashedDomainHandler } from "./infrastructure/handlers/crashed.domain-handler";
import {
  EXTERNAL_WALLET_CONFIG,
  type ExternalWalletConfig,
  externalWalletConfigFromEnv,
} from "./infrastructure/external-wallet/external-wallet.config";
import { ExternalWalletReader } from "./infrastructure/external-wallet/external-wallet.reader";
import { ExternalWalletRepository } from "./infrastructure/external-wallet/external-wallet.repository";
import { createSqsClient, WALLET_API_SQS } from "./infrastructure/external-wallet/sqs.client";
import { WagerQueuePublisher } from "./infrastructure/external-wallet/wager-queue.publisher";
import { WalletApiClient } from "./infrastructure/external-wallet/wallet-api.client";
import { WalletApiEventsConsumer } from "./infrastructure/external-wallet/wallet-api-events.consumer";
import { WalletBalanceStore } from "./infrastructure/nosql/wallet-balance.store";
import { CreateWalletController } from "./presentation/controllers/create-wallet.controller";
import { DepositController } from "./presentation/controllers/deposit.controller";
import { GetMyWalletController } from "./presentation/controllers/get-my-wallet.controller";
import { HealthController } from "./presentation/controllers/health.controller";
import { ReserveController } from "./presentation/controllers/reserve.controller";
import { WithdrawController } from "./presentation/controllers/withdraw.controller";
import { WalletResponseMapper } from "./presentation/mappers/wallet-response.mapper";
import { EVENT_BROKER_PROVIDER, MicroServiceName, RabbitMQEventBroker } from "@crash/events";

/**
 * The use cases behind the same controllers and handlers, in one of two modes:
 * - local (`bun run dev`): this service's Postgres is the ledger;
 * - external (`bun run start`, WALLET_API_URL set): the Wallet API is the source of truth
 *   and this service keeps only the user → wallet link and the bets awaiting an outcome.
 */
function walletProviders(external: ExternalWalletConfig | null): Provider[] {
  if (!external) {
    return [
      { provide: WALLET_REPOSITORY, useClass: PrismaWalletRepository },
      CreateWalletService,
      GetMyWalletService,
      DepositService,
      WithdrawService,
      ReserveFundsService,
      SettleCashedOutService,
      SettleCrashedService,
    ];
  }

  return [
    { provide: EXTERNAL_WALLET_CONFIG, useValue: external },
    { provide: WALLET_API_SQS, useValue: createSqsClient(external) },
    WalletApiClient,
    WagerQueuePublisher,
    ExternalWalletRepository,
    ExternalWalletReader,
    WalletApiEventsConsumer,
    { provide: CreateWalletService, useClass: ExternalCreateWalletService },
    { provide: GetMyWalletService, useClass: ExternalGetMyWalletService },
    { provide: DepositService, useClass: ExternalDepositService },
    { provide: WithdrawService, useClass: ExternalWithdrawService },
    { provide: ReserveFundsService, useClass: ExternalReserveFundsService },
    { provide: SettleCashedOutService, useClass: ExternalSettleCashedOutService },
    { provide: SettleCrashedService, useClass: ExternalSettleCrashedService },
  ];
}

@Module({
  imports: [
    AuthModule.forRoot({
      issuer: process.env.KEYCLOAK_ISSUER!,
      audience: process.env.KEYCLOAK_AUDIENCE!,
      jwksUri: process.env.KEYCLOAK_JWKS_URI!,
    }),
    RealTimeDbModule,
  ],
  controllers: [
    HealthController,
    CreateWalletController,
    GetMyWalletController,
    DepositController,
    WithdrawController,
    ReserveController,
  ],
  providers: [
    {
      provide: EVENT_BROKER_PROVIDER,
      useValue: new RabbitMQEventBroker(
        MicroServiceName.Wallets
      ),
    },
    PrismaService,
    WalletBalanceStore,
    OperationMapper,
    ReserveMapper,
    WalletMapper,
    WalletResponseMapper,
    ...walletProviders(externalWalletConfigFromEnv()),
    BetPlacedDomainHandler,
    CashedOutDomainHandler,
    CrashedDomainHandler,
  ],
})
export class AppModule {}
