import { Injectable, Logger } from "@nestjs/common";
import { type IError, Output, throwFailOutput } from "ddd-tool-kit";

import { UserIdValueObject } from "../../../domain/value-objects/user-id/user-id.value-object";
import { WALLET_DOES_NOT_EXIST } from "../../../domain/wallet.errors";
import {
  ExternalWalletReader,
  type ExternalWalletView,
} from "../../../infrastructure/external-wallet/external-wallet.reader";
import { ExternalWalletRepository } from "../../../infrastructure/external-wallet/external-wallet.repository";
import { WalletBalanceStore } from "../../../infrastructure/nosql/wallet-balance.store";
import type { Service } from "../service.interface";
import type { IGetMyWalletInput } from "./get-my-wallet.input";
import type { IGetMyWalletOutput } from "./get-my-wallet.output";

/** External mode: the wallet as the Wallet API has it right now. */
@Injectable()
export class ExternalGetMyWalletService implements Service<IGetMyWalletInput, IGetMyWalletOutput> {
  private readonly logger = new Logger(ExternalGetMyWalletService.name);

  constructor(
    private readonly links: ExternalWalletRepository,
    private readonly reader: ExternalWalletReader,
    private readonly balanceStore: WalletBalanceStore,
  ) {}

  async execute(input: IGetMyWalletInput): Promise<Output<IGetMyWalletOutput> | Output<IError>> {
    try {
      const userIdOut = UserIdValueObject.init({ value: input.userId });
      if (userIdOut.isFailure) return throwFailOutput(userIdOut);

      const link = await this.links.findByUserId((userIdOut.result as UserIdValueObject).value);
      if (!link) return Output.fail(WALLET_DOES_NOT_EXIST);

      const view = await this.reader.read(link, { history: true });
      if (view.isFailure) return throwFailOutput(view);
      const { wallet, version } = view.result as ExternalWalletView;

      await this.balanceStore.setIfNewer(link.userId, wallet.balance.cents, version);
      return Output.success({ wallet });
    } catch (error) {
      this.logger.error("Failed to read wallet from the Wallet API", error as Error);
      return Output.fail({ message: "Internal server error while reading wallet.", statusCode: 500 });
    }
  }
}
