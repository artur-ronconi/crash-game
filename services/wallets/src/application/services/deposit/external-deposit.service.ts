import { Injectable, Logger } from "@nestjs/common";
import { type IError, Output } from "ddd-tool-kit";

import { ExternalWalletReader } from "../../../infrastructure/external-wallet/external-wallet.reader";
import { ExternalWalletRepository } from "../../../infrastructure/external-wallet/external-wallet.repository";
import { WalletApiClient } from "../../../infrastructure/external-wallet/wallet-api.client";
import { WalletBalanceStore } from "../../../infrastructure/nosql/wallet-balance.store";
import { moveExternalFunds } from "../external-move-funds";
import type { Service } from "../service.interface";
import type { IDepositInput } from "./deposit.input";
import type { IDepositOutput } from "./deposit.output";

/** External mode: POST /wallets/:id/deposits on the Wallet API. */
@Injectable()
export class ExternalDepositService implements Service<IDepositInput, IDepositOutput> {
  private readonly logger = new Logger(ExternalDepositService.name);

  constructor(
    private readonly api: WalletApiClient,
    private readonly links: ExternalWalletRepository,
    private readonly reader: ExternalWalletReader,
    private readonly balanceStore: WalletBalanceStore,
  ) {}

  async execute(input: IDepositInput): Promise<Output<IDepositOutput> | Output<IError>> {
    try {
      const { api, links, reader, balanceStore } = this;
      return await moveExternalFunds({ api, links, reader, balanceStore }, "deposit", input);
    } catch (error) {
      this.logger.error("Failed to deposit on the Wallet API", error as Error);
      return Output.fail({ message: "Internal server error while depositing funds.", statusCode: 500 });
    }
  }
}
