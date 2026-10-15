import { Injectable, Logger } from "@nestjs/common";
import { MoneyValueObject } from "@crash/domain";
import { type IError, Output, throwFailOutput } from "ddd-tool-kit";

import { UserIdValueObject } from "../../../domain/value-objects/user-id/user-id.value-object";
import { WALLET_DOES_NOT_EXIST } from "../../../domain/wallet.errors";
import { ExternalWalletRepository } from "../../../infrastructure/external-wallet/external-wallet.repository";
import { WagerQueuePublisher } from "../../../infrastructure/external-wallet/wager-queue.publisher";
import { WALLET_API_UNAVAILABLE } from "../../../infrastructure/external-wallet/wallet-api.client";
import { WalletBalanceStore } from "../../../infrastructure/nosql/wallet-balance.store";
import type { Service } from "../service.interface";
import type { ISettleCashedOutInput } from "./settle-cashed-out.input";
import type { ISettleCashedOutOutput } from "./settle-cashed-out.output";

/**
 * External mode: a cashout becomes a WIN of stake + profit, sent through the Wallet API's
 * queue. It is sent even when the bet is no longer pending (e.g. round.crashed was handled
 * first and already sent its LOSS): the WIN is idempotent per bet, and a cashout the game
 * accepted must be paid. The balance cache follows from the WalletBalanceChanged event.
 */
@Injectable()
export class ExternalSettleCashedOutService
  implements Service<ISettleCashedOutInput, ISettleCashedOutOutput>
{
  private readonly logger = new Logger(ExternalSettleCashedOutService.name);

  constructor(
    private readonly links: ExternalWalletRepository,
    private readonly publisher: WagerQueuePublisher,
    private readonly balanceStore: WalletBalanceStore,
  ) {}

  async execute(input: ISettleCashedOutInput): Promise<Output<ISettleCashedOutOutput> | Output<IError>> {
    try {
      const userIdOut = UserIdValueObject.init({ value: input.userId });
      if (userIdOut.isFailure) return throwFailOutput(userIdOut);

      const link = await this.links.findByUserId((userIdOut.result as UserIdValueObject).value);
      if (!link) return Output.fail(WALLET_DOES_NOT_EXIST);

      const stakeOut = MoneyValueObject.fromCents(input.stakedAmountCents);
      if (stakeOut.isFailure) return throwFailOutput(stakeOut);
      const profitOut = MoneyValueObject.fromCents(input.netProfitCents);
      if (profitOut.isFailure) return throwFailOutput(profitOut);
      const payoutOut = (stakeOut.result as MoneyValueObject).add(profitOut.result as MoneyValueObject);
      if (payoutOut.isFailure) return throwFailOutput(payoutOut);

      try {
        await this.publisher.publish(link, {
          kind: "WIN",
          betId: input.betId,
          roundId: input.roundId,
          amount: payoutOut.result as MoneyValueObject,
        });
      } catch (error) {
        this.logger.error(`WIN ${input.betId} could not be enqueued`, error as Error);
        return Output.fail(WALLET_API_UNAVAILABLE);
      }
      await this.links.removePendingBet(input.betId);

      const state = await this.balanceStore.get(link.userId);
      return Output.success({ userId: link.userId, balanceCents: state?.balanceCents ?? "0" });
    } catch (error) {
      this.logger.error("Failed to settle cashout on the Wallet API", error as Error);
      return Output.fail({ message: "Internal error while settling cashout.", statusCode: 500 });
    }
  }
}
