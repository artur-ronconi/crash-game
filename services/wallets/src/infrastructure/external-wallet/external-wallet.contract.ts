import type { MoneyValueObject } from "@crash/domain";

/**
 * This service's view of the external Wallet API contract (documented in its Swagger,
 * including the messaging contracts). Kept local on purpose: nothing is imported from
 * the other project.
 */

export const PROVIDER_ID = "crash-game";
export const GAME_ID = "crash";
export const CURRENCY = "BRL";

/** Money on the API: a decimal string with exactly 2 places. */
export interface RemoteMoney {
  amount: string;
  currency: string;
}

export function toRemoteMoney(money: MoneyValueObject): RemoteMoney {
  const cents = money.cents;
  return {
    amount: `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`,
    currency: CURRENCY,
  };
}

/** "520.16" → 52016n. Throws on anything that is not a non-negative 2-place decimal. */
export function fromRemoteAmount(amount: string): bigint {
  const match = /^(\d+)\.(\d{2})$/.exec(amount);
  if (!match) throw new Error(`Unexpected money amount from the Wallet API: "${amount}"`);
  return BigInt(match[1]) * 100n + BigInt(match[2]);
}

export interface RemoteWallet {
  id: string;
  playerId: string;
  balance: RemoteMoney;
  /** Starts at 1 and increases on every balance change. */
  version: number;
}

export interface RemoteLedgerEntry {
  id: string;
  transactionId: string;
  direction: "CREDIT" | "DEBIT";
  money: RemoteMoney;
  createdAt: string;
}

/** Envelope of every message the API publishes to its events queue. */
export interface IntegrationEventEnvelope<TData = Record<string, unknown>> {
  eventId: string;
  eventType: string;
  aggregateId: string;
  correlationId: string;
  causationId?: string;
  occurredAt: string;
  version: number;
  data: TData;
}

export interface WalletBalanceChangedData {
  walletId: string;
  transactionId: string;
  direction: "CREDIT" | "DEBIT";
  money: RemoteMoney;
  balanceBefore: RemoteMoney;
  balanceAfter: RemoteMoney;
  walletVersion: number;
}

export interface WagerTransactionEventData {
  transactionId: string;
  providerId: string;
  externalTransactionId: string;
  walletId: string;
  playerId: string;
  roundId: string;
  kind: string;
  status: string;
  money: RemoteMoney;
  failureCode?: string;
}

/** Ids derived from the bet, so every retry of the same settlement is the same request. */
export function wagerIds(kind: "BET" | "WIN" | "LOSS", betId: string) {
  const externalTransactionId = `${kind.toLowerCase()}:${betId}`;
  return {
    externalTransactionId,
    idempotencyKey: `${PROVIDER_ID}:${externalTransactionId}`,
  };
}
