import { Injectable, Logger } from "@nestjs/common";
import { MoneyValueObject } from "@crash/domain";
import { type IError, IdValueObject, Output, throwFailOutput } from "ddd-tool-kit";

import { UserIdValueObject } from "../../../domain/value-objects/user-id/user-id.value-object";
import { WALLET_DOES_NOT_EXIST } from "../../../domain/wallet.errors";
import {
  ExternalWalletReader,
  type ExternalWalletView,
} from "../../../infrastructure/external-wallet/external-wallet.reader";
import {
  type ExternalWalletLink,
  ExternalWalletRepository,
} from "../../../infrastructure/external-wallet/external-wallet.repository";
import { WalletApiClient } from "../../../infrastructure/external-wallet/wallet-api.client";
import { WalletBalanceStore } from "../../../infrastructure/nosql/wallet-balance.store";
import type { Service } from "../service.interface";
import type { IReserveFundsInput } from "./reserve-funds.input";
import type { IReserveFundsOutput } from "./reserve-funds.output";

/**
 * External mode: a placed bet becomes a BET on the Wallet API, over HTTP because it needs
 * the answer right away (the API decides whether the balance covers it). The BET debits
 * at once, so there is no reserve: the bet is only remembered as pending until its WIN
 * or LOSS.
 */
@Injectable()
export class ExternalReserveFundsService implements Service<IReserveFundsInput, IReserveFundsOutput> {
  private readonly logger = new Logger(ExternalReserveFundsService.name);

  constructor(
    private readonly api: WalletApiClient,
    private readonly links: ExternalWalletRepository,
    private readonly reader: ExternalWalletReader,
    private readonly balanceStore: WalletBalanceStore,
  ) {}

  async execute(input: IReserveFundsInput): Promise<Output<IReserveFundsOutput> | Output<IError>> {
    try {
      const userIdOut = UserIdValueObject.init({ value: input.userId });
      if (userIdOut.isFailure) return throwFailOutput(userIdOut);

      const amountOut = MoneyValueObject.fromCents(input.amountCents);
      if (amountOut.isFailure) return throwFailOutput(amountOut);
      const roundIdOut = IdValueObject.init({ value: input.roundId });
      if (roundIdOut.isFailure) return throwFailOutput(roundIdOut);
      const betIdOut = IdValueObject.init({ value: input.betId });
      if (betIdOut.isFailure) return throwFailOutput(betIdOut);

      const link = await this.links.findByUserId((userIdOut.result as UserIdValueObject).value);
      if (!link) return Output.fail(WALLET_DOES_NOT_EXIST);

      // A redelivered bet.placed: the BET is idempotent anyway, this only skips the call.
      if (!(await this.links.hasPendingBet(input.betId))) {
        const bet = await this.api.placeBet(link, {
          betId: input.betId,
          roundId: input.roundId,
          amount: amountOut.result as MoneyValueObject,
        });
        if (bet.isFailure) {
          this.logger.warn(`BET ${input.betId} refused by the Wallet API: ${(bet.result as IError).message}`);
          return throwFailOutput(bet);
        }
        await this.links.addPendingBet({ betId: input.betId, roundId: input.roundId, userId: link.userId });
      }

      return this.respond(link, input.betId);
    } catch (error) {
      this.logger.error("Failed to place the BET on the Wallet API", error as Error);
      return Output.fail({ message: "Internal error while reserving funds.", statusCode: 500 });
    }
  }

  private async respond(
    link: ExternalWalletLink,
    betId: string,
  ): Promise<Output<IReserveFundsOutput> | Output<IError>> {
    const view = await this.reader.read(link, { history: false });
    if (view.isFailure) return throwFailOutput(view);
    const { wallet, version } = view.result as ExternalWalletView;

    await this.balanceStore.setIfNewer(link.userId, wallet.balance.cents, version);
    return Output.success({ wallet, reserveId: betId });
  }
}
