import { Injectable, Logger } from "@nestjs/common";
import { MoneyValueObject } from "@crash/domain";
import { type IError, IdValueObject, Output, throwFailOutput } from "ddd-tool-kit";

import { UserIdValueObject } from "../../../domain/value-objects/user-id/user-id.value-object";
import type { ExternalWalletView } from "../../../infrastructure/external-wallet/external-wallet.reader";
import { ExternalWalletReader } from "../../../infrastructure/external-wallet/external-wallet.reader";
import { ExternalWalletRepository } from "../../../infrastructure/external-wallet/external-wallet.repository";
import type { RemoteWallet } from "../../../infrastructure/external-wallet/external-wallet.contract";
import { WalletApiClient } from "../../../infrastructure/external-wallet/wallet-api.client";
import { WalletBalanceStore } from "../../../infrastructure/nosql/wallet-balance.store";
import type { Service } from "../service.interface";
import type { ICreateWalletInput } from "./create-wallet.input";
import type { ICreateWalletOutput } from "./create-wallet.output";

/**
 * External mode: opens the user's wallet on the Wallet API (idempotent per user) and
 * keeps only the link to it.
 */
@Injectable()
export class ExternalCreateWalletService implements Service<ICreateWalletInput, ICreateWalletOutput> {
  private readonly logger = new Logger(ExternalCreateWalletService.name);
  private readonly initialBalanceCents = BigInt(process.env.WALLET_INITIAL_BALANCE_CENTS ?? "50000");

  constructor(
    private readonly api: WalletApiClient,
    private readonly links: ExternalWalletRepository,
    private readonly reader: ExternalWalletReader,
    private readonly balanceStore: WalletBalanceStore,
  ) {}

  async execute(input: ICreateWalletInput): Promise<Output<ICreateWalletOutput> | Output<IError>> {
    try {
      const userIdOut = UserIdValueObject.init({ value: input.userId });
      if (userIdOut.isFailure) return throwFailOutput(userIdOut);
      const userId = (userIdOut.result as UserIdValueObject).value;

      let link = await this.links.findByUserId(userId);
      const wasCreated = !link;

      if (!link) {
        const initialBalance = MoneyValueObject.init({ value: this.initialBalanceCents });
        if (initialBalance.isFailure) return throwFailOutput(initialBalance);

        // The API allows one wallet per playerId and cannot look a wallet up by player,
        // so the playerId carries a suffix: a fresh environment here never collides
        // with a wallet the API kept from an earlier one.
        const playerId = `${userId}:${IdValueObject.getDefault().value}`;
        const created = await this.api.createWallet(playerId, initialBalance.result as MoneyValueObject);
        if (created.isFailure) return throwFailOutput(created);

        link = await this.links.create({
          userId,
          walletId: (created.result as RemoteWallet).id,
          playerId,
        });
      }

      const view = await this.reader.read(link, { history: true });
      if (view.isFailure) return throwFailOutput(view);
      const { wallet, version } = view.result as ExternalWalletView;

      await this.balanceStore.setIfNewer(userId, wallet.balance.cents, version);
      return Output.success({ wallet, wasCreated });
    } catch (error) {
      this.logger.error("Failed to create wallet on the Wallet API", error as Error);
      return Output.fail({ message: "Internal server error while creating wallet.", statusCode: 500 });
    }
  }
}
