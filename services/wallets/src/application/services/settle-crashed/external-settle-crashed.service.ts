import { Injectable, Logger } from "@nestjs/common";
import { MoneyValueObject } from "@crash/domain";
import { type IError, Output } from "ddd-tool-kit";

import { ExternalWalletRepository } from "../../../infrastructure/external-wallet/external-wallet.repository";
import { WagerQueuePublisher } from "../../../infrastructure/external-wallet/wager-queue.publisher";
import type { Service } from "../service.interface";
import type { ISettleCrashedInput } from "./settle-crashed.input";
import type { ISettleCrashedOutput } from "./settle-crashed.output";

/**
 * External mode: every bet of the round still pending at the crash lost. Each gets a LOSS
 * of 0.00 through the Wallet API's queue: it moves no money (the BET already debited the
 * stake), it closes the wager on the API's records.
 */
@Injectable()
export class ExternalSettleCrashedService implements Service<ISettleCrashedInput, ISettleCrashedOutput> {
  private readonly logger = new Logger(ExternalSettleCrashedService.name);

  constructor(
    private readonly links: ExternalWalletRepository,
    private readonly publisher: WagerQueuePublisher,
  ) {}

  async execute(input: ISettleCrashedInput): Promise<Output<ISettleCrashedOutput> | Output<IError>> {
    try {
      const pending = await this.links.pendingBetsForRound(input.roundId);
      let settledCount = 0;

      for (const bet of pending) {
        const link = await this.links.findByUserId(bet.userId);
        if (!link) {
          this.logger.warn(`LOSS ${bet.betId} skipped: user ${bet.userId} has no external wallet.`);
          continue;
        }
        try {
          await this.publisher.publish(link, {
            kind: "LOSS",
            betId: bet.betId,
            roundId: bet.roundId,
            amount: MoneyValueObject.zero(),
          });
        } catch (error) {
          this.logger.error(`LOSS ${bet.betId} could not be enqueued`, error as Error);
          continue;
        }
        await this.links.removePendingBet(bet.betId);
        settledCount += 1;
      }

      return Output.success({ settledCount, roundId: input.roundId });
    } catch (error) {
      this.logger.error("Failed to settle crashed round on the Wallet API", error as Error);
      return Output.fail({ message: "Internal error while settling crashed round.", statusCode: 500 });
    }
  }
}
