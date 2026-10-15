import type { MoneyValueObject } from "@crash/domain";
import type { IError, Output } from "ddd-tool-kit";

import type { OperationEntity } from "../../domain/entities/operation/operation.entity";
import type { ReserveEntity } from "../../domain/entities/reserve/reserve.entity";
import type { WalletAggregateRoot } from "../../domain/wallet.aggregate-root";

export type LedgerMode = "local" | "remote";

/**
 * Where money movements are executed.
 *
 * - `local`: this service's Postgres is the source of truth; nothing else happens.
 * - `remote` (WALLET_API_URL set): every movement is applied first on the external
 *   Wallet API and is only persisted locally after the API accepted it.
 *
 * Callers run the domain operation first (validation, invariants), then the gateway,
 * then save. A failure from the gateway means: do not save.
 */
export interface WalletLedgerGateway {
  readonly mode: LedgerMode;
  open(wallet: WalletAggregateRoot): Promise<Output<void | IError>>;
  deposit(wallet: WalletAggregateRoot, operation: OperationEntity): Promise<Output<void | IError>>;
  withdraw(wallet: WalletAggregateRoot, operation: OperationEntity): Promise<Output<void | IError>>;
  placeBet(wallet: WalletAggregateRoot, reserve: ReserveEntity): Promise<Output<void | IError>>;
  /** `payout` is what goes back to the player: stake + net profit. */
  settleWin(
    wallet: WalletAggregateRoot,
    reserve: ReserveEntity,
    payout: MoneyValueObject,
  ): Promise<Output<void | IError>>;
  settleLoss(wallet: WalletAggregateRoot, reserve: ReserveEntity): Promise<Output<void | IError>>;
}

export const WALLET_LEDGER_GATEWAY = Symbol("WalletLedgerGateway");
