import { Injectable, Logger } from "@nestjs/common";
import { type IError, Output } from "ddd-tool-kit";

import { ExternalWalletReader } from "../../../infrastructure/external-wallet/external-wallet.reader";
import { ExternalWalletRepository } from "../../../infrastructure/external-wallet/external-wallet.repository";
import { WalletApiClient } from "../../../infrastructure/external-wallet/wallet-api.client";
import { WalletBalanceStore } from "../../../infrastructure/nosql/wallet-balance.store";
import { moveExternalFunds } from "../external-move-funds";
import type { Service } from "../service.interface";
import type { IWithdrawInput } from "./withdraw.input";
import type { IWithdrawOutput } from "./withdraw.output";

/** External mode: POST /wallets/:id/withdrawals on the Wallet API (it refuses an overdraft with 422). */
@Injectable()
export class ExternalWithdrawService implements Service<IWithdrawInput, IWithdrawOutput> {
  private readonly logger = new Logger(ExternalWithdrawService.name);

  constructor(
    private readonly api: WalletApiClient,
    private readonly links: ExternalWalletRepository,
    private readonly reader: ExternalWalletReader,
    private readonly balanceStore: WalletBalanceStore,
  ) {}

  async execute(input: IWithdrawInput): Promise<Output<IWithdrawOutput> | Output<IError>> {
    try {
      const { api, links, reader, balanceStore } = this;
      return await moveExternalFunds({ api, links, reader, balanceStore }, "withdraw", input);
    } catch (error) {
      this.logger.error("Failed to withdraw on the Wallet API", error as Error);
      return Output.fail({ message: "Internal server error while withdrawing funds.", statusCode: 500 });
    }
  }
}
