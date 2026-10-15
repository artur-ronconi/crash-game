import { Injectable } from "@nestjs/common";
import { MoneyValueObject } from "@crash/domain";
import { DateValueObject, type IError, IdValueObject, Output } from "ddd-tool-kit";

import { OperationEntity } from "../../domain/entities/operation/operation.entity";
import type { OperationType } from "../../domain/value-objects/operation-type/operation-type.props";
import { OperationTypeValueObject } from "../../domain/value-objects/operation-type/operation-type.value-object";
import { UserIdValueObject } from "../../domain/value-objects/user-id/user-id.value-object";
import { WalletAggregateRoot } from "../../domain/wallet.aggregate-root";
import { fromRemoteAmount, type RemoteLedgerEntry } from "./external-wallet.contract";
import type { ExternalWalletLink } from "./external-wallet.repository";
import { WalletApiClient } from "./wallet-api.client";

const HISTORY_SIZE = 20;

export interface ExternalWalletView {
  wallet: WalletAggregateRoot;
  /** The API's wallet version: orders concurrent writes of the balance cache. */
  version: number;
}

/**
 * Builds the wallet the frontend sees from the API, the source of truth: balance from
 * GET /wallets/:id and history from its ledger. There are no reserves in this mode
 * (a BET already debits), so available = balance.
 */
@Injectable()
export class ExternalWalletReader {
  constructor(private readonly api: WalletApiClient) {}

  async read(
    link: ExternalWalletLink,
    options: { history: boolean },
  ): Promise<Output<ExternalWalletView> | Output<IError>> {
    const remote = await this.api.getWallet(link.walletId);
    if (remote.isFailure) return Output.fail(remote.result as IError);
    const { balance, version } = remote.result as { balance: { amount: string }; version: number };

    let historic: OperationEntity[] = [];
    if (options.history) {
      const ledger = await this.api.getLedger(link.walletId, HISTORY_SIZE);
      if (ledger.isFailure) return Output.fail(ledger.result as IError);
      historic = await this.toOperations(ledger.result as RemoteLedgerEntry[]);
    }

    const wallet = WalletAggregateRoot.init({
      id: IdValueObject.init({ value: link.walletId }).result as IdValueObject,
      userId: UserIdValueObject.init({ value: link.userId }).result as UserIdValueObject,
      balance: MoneyValueObject.init({ value: fromRemoteAmount(balance.amount) })
        .result as MoneyValueObject,
      reserveds: [],
      historic,
      createdAt: DateValueObject.init({ value: link.createdAt }).result as DateValueObject,
      updatedAt: DateValueObject.getDefault(),
    });
    if (wallet.isFailure) return Output.fail(wallet.result as IError);

    return Output.success({ wallet: wallet.result as WalletAggregateRoot, version });
  }

  private async toOperations(entries: RemoteLedgerEntry[]): Promise<OperationEntity[]> {
    const kinds = await Promise.all(entries.map((e) => this.api.getTransactionKind(e.transactionId)));
    return entries.map(
      (entry, index) =>
        OperationEntity.init({
          id: IdValueObject.init({ value: entry.id }).result as IdValueObject,
          type: OperationTypeValueObject.init({ value: operationType(kinds[index], entry.direction) })
            .result as OperationTypeValueObject,
          funds: MoneyValueObject.init({ value: fromRemoteAmount(entry.money.amount) })
            .result as MoneyValueObject,
          createdAt: DateValueObject.init({ value: new Date(entry.createdAt) }).result as DateValueObject,
        }).result as OperationEntity,
    );
  }
}

/** API transaction kind → the operation types the frontend knows. */
export function operationType(kind: string | null, direction: "CREDIT" | "DEBIT"): OperationType {
  switch (kind) {
    case "OPENING":
    case "DEPOSIT":
      return "DEPOSIT";
    case "WITHDRAWAL":
      return "WITHDRAW";
    case "BET":
      return "RESERVE";
    case "WIN":
    case "REFUND":
      return "WIN";
    default:
      // ROLLBACK or an unreadable kind: the direction is still right.
      return direction === "CREDIT" ? "WIN" : "LOST";
  }
}
