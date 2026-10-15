import { Inject, Injectable, Logger } from "@nestjs/common";
import type { MoneyValueObject } from "@crash/domain";
import { type IError, Output } from "ddd-tool-kit";

import { INSUFFICIENT_FUNDS } from "../../domain/wallet.errors";
import { EXTERNAL_WALLET_CONFIG, type ExternalWalletConfig } from "./external-wallet.config";
import {
  GAME_ID,
  PROVIDER_ID,
  type RemoteLedgerEntry,
  type RemoteWallet,
  toRemoteMoney,
  wagerIds,
} from "./external-wallet.contract";
import type { ExternalWalletLink } from "./external-wallet.repository";

const TIMEOUT_MS = 5_000;
const KIND_CACHE_LIMIT = 5_000;

export const WALLET_API_UNAVAILABLE: IError = {
  message: "Wallet API is unavailable. Try again.",
  statusCode: 503,
};

interface Response {
  status: number;
  body: Record<string, unknown>;
}

/**
 * HTTP side of the external Wallet API: wallet creation, reads, deposits, withdrawals
 * and BET (which needs an answer right away). WIN and LOSS go through the queue
 * (WagerQueuePublisher).
 */
@Injectable()
export class WalletApiClient {
  private readonly logger = new Logger(WalletApiClient.name);
  /** A transaction's kind never changes, so it is safe to remember. */
  private readonly kinds = new Map<string, string>();

  constructor(@Inject(EXTERNAL_WALLET_CONFIG) private readonly config: ExternalWalletConfig) {}

  async createWallet(
    playerId: string,
    initialBalance: MoneyValueObject,
  ): Promise<Output<RemoteWallet> | Output<IError>> {
    const sent = await this.request("POST", "/wallets", {
      playerId,
      initialBalance: toRemoteMoney(initialBalance),
    });
    if (sent.isFailure) return Output.fail(sent.result as IError);
    const { status, body } = sent.result as Response;
    if (status !== 201) return this.rejected("wallet creation", status, body);
    return Output.success(body as unknown as RemoteWallet);
  }

  async getWallet(walletId: string): Promise<Output<RemoteWallet> | Output<IError>> {
    const sent = await this.request("GET", `/wallets/${walletId}`);
    if (sent.isFailure) return Output.fail(sent.result as IError);
    const { status, body } = sent.result as Response;
    if (status !== 200) return this.rejected("wallet read", status, body);
    return Output.success(body as unknown as RemoteWallet);
  }

  /** Newest first. */
  async getLedger(
    walletId: string,
    limit: number,
  ): Promise<Output<RemoteLedgerEntry[]> | Output<IError>> {
    const sent = await this.request("GET", `/wallets/${walletId}/ledger?limit=${limit}`);
    if (sent.isFailure) return Output.fail(sent.result as IError);
    const { status, body } = sent.result as Response;
    if (status !== 200) return this.rejected("ledger read", status, body);
    return Output.success((body.items ?? []) as RemoteLedgerEntry[]);
  }

  /** Kind (BET, WIN, DEPOSIT…) of a transaction, or null when it cannot be read. */
  async getTransactionKind(transactionId: string): Promise<string | null> {
    const cached = this.kinds.get(transactionId);
    if (cached) return cached;

    const sent = await this.request("GET", `/wagering/transactions/${transactionId}`);
    if (sent.isFailure) return null;
    const { status, body } = sent.result as Response;
    if (status !== 200 || typeof body.kind !== "string") return null;

    if (this.kinds.size >= KIND_CACHE_LIMIT) this.kinds.clear();
    this.kinds.set(transactionId, body.kind);
    return body.kind;
  }

  deposit(
    link: ExternalWalletLink,
    amount: MoneyValueObject,
    idempotencyKey: string,
  ): Promise<Output<void> | Output<IError>> {
    return this.moveFunds(link, "deposits", amount, idempotencyKey);
  }

  withdraw(
    link: ExternalWalletLink,
    amount: MoneyValueObject,
    idempotencyKey: string,
  ): Promise<Output<void> | Output<IError>> {
    return this.moveFunds(link, "withdrawals", amount, idempotencyKey);
  }

  async placeBet(
    link: ExternalWalletLink,
    bet: { betId: string; roundId: string; amount: MoneyValueObject },
  ): Promise<Output<void> | Output<IError>> {
    const { externalTransactionId, idempotencyKey } = wagerIds("BET", bet.betId);
    const sent = await this.request(
      "POST",
      "/wagering/transactions",
      {
        providerId: PROVIDER_ID,
        externalTransactionId,
        playerId: link.playerId,
        walletId: link.walletId,
        roundId: bet.roundId,
        gameId: GAME_ID,
        kind: "BET",
        money: toRemoteMoney(bet.amount),
      },
      idempotencyKey,
    );
    if (sent.isFailure) return Output.fail(sent.result as IError);
    return this.settled("BET", sent.result as Response);
  }

  private async moveFunds(
    link: ExternalWalletLink,
    route: "deposits" | "withdrawals",
    amount: MoneyValueObject,
    idempotencyKey: string,
  ): Promise<Output<void> | Output<IError>> {
    const sent = await this.request(
      "POST",
      `/wallets/${link.walletId}/${route}`,
      { money: toRemoteMoney(amount) },
      idempotencyKey,
    );
    if (sent.isFailure) return Output.fail(sent.result as IError);
    return this.settled(route, sent.result as Response);
  }

  /** 200 (replay) and 201 (new) are processed; REJECTED comes back as 422 with the reason. */
  private settled(operation: string, { status, body }: Response): Output<void> | Output<IError> {
    if (status === 200 || status === 201) return Output.success() as Output<void>;
    if (status === 422 && body.failureCode === "INSUFFICIENT_FUNDS") {
      return Output.fail(INSUFFICIENT_FUNDS);
    }
    return this.rejected(operation, status, body);
  }

  private rejected(operation: string, status: number, body: Record<string, unknown>): Output<IError> {
    if (status >= 500) return Output.fail(WALLET_API_UNAVAILABLE);
    const code = body.failureCode ?? body.code ?? status;
    this.logger.warn(`Wallet API rejected the ${operation}: ${status} ${String(code)}`);
    return Output.fail({
      message: `Wallet API rejected the ${operation} (${String(code)}).`,
      statusCode: 502,
    });
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    payload?: unknown,
    idempotencyKey?: string,
  ): Promise<Output<Response> | Output<IError>> {
    try {
      const response = await fetch(`${this.config.apiUrl}${path}`, {
        method,
        headers: {
          ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const raw = await response.text();
      const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
      return Output.success({ status: response.status, body });
    } catch (error) {
      this.logger.error(`Wallet API call failed: ${method} ${path}`, error as Error);
      return Output.fail(WALLET_API_UNAVAILABLE);
    }
  }
}
