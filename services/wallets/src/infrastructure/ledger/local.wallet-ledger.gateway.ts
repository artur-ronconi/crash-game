import { Injectable } from "@nestjs/common";
import { type IError, Output } from "ddd-tool-kit";

import type { WalletLedgerGateway } from "./wallet-ledger.gateway";

/** Local mode: the wallet's own database is the ledger, so every movement is accepted as-is. */
@Injectable()
export class LocalWalletLedgerGateway implements WalletLedgerGateway {
  readonly mode = "local" as const;

  async open(): Promise<Output<void | IError>> {
    return Output.success();
  }

  async deposit(): Promise<Output<void | IError>> {
    return Output.success();
  }

  async withdraw(): Promise<Output<void | IError>> {
    return Output.success();
  }

  async placeBet(): Promise<Output<void | IError>> {
    return Output.success();
  }

  async settleWin(): Promise<Output<void | IError>> {
    return Output.success();
  }

  async settleLoss(): Promise<Output<void | IError>> {
    return Output.success();
  }
}
