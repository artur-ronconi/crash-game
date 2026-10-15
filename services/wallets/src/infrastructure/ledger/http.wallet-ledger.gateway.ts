import { Logger } from "@nestjs/common";
import type { MoneyValueObject } from "@crash/domain";
import { type IError, Output } from "ddd-tool-kit";

import type { OperationEntity } from "../../domain/entities/operation/operation.entity";
import type { ReserveEntity } from "../../domain/entities/reserve/reserve.entity";
import { INSUFFICIENT_FUNDS } from "../../domain/wallet.errors";
import type { WalletAggregateRoot } from "../../domain/wallet.aggregate-root";
import type { PrismaService } from "../database/prisma.service";
import type { WalletLedgerGateway } from "./wallet-ledger.gateway";

const PROVIDER_ID = "crash-game";
const GAME_ID = "crash";
const CURRENCY = "BRL";
const TIMEOUT_MS = 5_000;

const WALLET_API_UNAVAILABLE: IError = {
  message: "Wallet API is unavailable. Try again.",
  statusCode: 503,
};

const WALLET_NOT_LINKED: IError = {
  message: "Wallet is not linked to the Wallet API.",
  statusCode: 409,
};

interface RemoteResponse {
  status: number;
  body: Record<string, unknown>;
}

/** Cents → the API's money format: decimal string with exactly 2 places. */
export function toRemoteAmount(money: MoneyValueObject): string {
  const cents = money.cents;
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/**
 * Remote mode: the external Wallet API (WALLET_API_URL) holds the money.
 *
 * Mapping (local model → API):
 * - open        → POST /wallets with the available funds as initial balance
 * - deposit     → POST /wallets/:id/deposits
 * - withdraw    → POST /wallets/:id/withdrawals
 * - placeBet    → BET  (debits the stake; locally it stays "reserved")
 * - settleWin   → WIN  of stake + profit, referencing the BET
 * - settleLoss  → LOSS of 0.00 (stake was already debited by the BET)
 *
 * So the API balance always equals the local `availableFunds`. Every call carries an
 * Idempotency-Key derived from stable ids (betId / operation id), so retries never
 * move money twice.
 */
export class HttpWalletLedgerGateway implements WalletLedgerGateway {
  readonly mode = "remote" as const;
  private readonly logger = new Logger(HttpWalletLedgerGateway.name);
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly prisma: PrismaService,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async open(wallet: WalletAggregateRoot): Promise<Output<void | IError>> {
    const linked = await this.prisma.remoteWalletLink.findUnique({
      where: { walletId: wallet.id.value },
    });
    if (linked) return Output.success();

    // One API wallet per local wallet: a fresh environment here never collides
    // (409 WALLET_ALREADY_EXISTS) with a wallet the API kept from a previous one.
    const remotePlayerId = `${wallet.userId.value}:${wallet.id.value}`;
    const sent = await this.post("/wallets", {
      playerId: remotePlayerId,
      initialBalance: { amount: toRemoteAmount(wallet.availableFunds), currency: CURRENCY },
    });
    if (sent.isFailure) return Output.fail(sent.result as IError);

    const { status, body } = sent.result as RemoteResponse;
    if (status !== 201 || typeof body.id !== "string") {
      return this.rejected("wallet creation", status, body);
    }

    await this.prisma.remoteWalletLink.create({
      data: { walletId: wallet.id.value, remoteWalletId: body.id, remotePlayerId },
    });
    return Output.success();
  }

  async deposit(
    wallet: WalletAggregateRoot,
    operation: OperationEntity,
  ): Promise<Output<void | IError>> {
    return this.moveFunds(wallet, "deposits", operation);
  }

  async withdraw(
    wallet: WalletAggregateRoot,
    operation: OperationEntity,
  ): Promise<Output<void | IError>> {
    return this.moveFunds(wallet, "withdrawals", operation);
  }

  async placeBet(
    wallet: WalletAggregateRoot,
    reserve: ReserveEntity,
  ): Promise<Output<void | IError>> {
    return this.wager(wallet, reserve, "BET", reserve.funds);
  }

  async settleWin(
    wallet: WalletAggregateRoot,
    reserve: ReserveEntity,
    payout: MoneyValueObject,
  ): Promise<Output<void | IError>> {
    return this.wager(wallet, reserve, "WIN", payout);
  }

  async settleLoss(
    wallet: WalletAggregateRoot,
    reserve: ReserveEntity,
  ): Promise<Output<void | IError>> {
    return this.wager(wallet, reserve, "LOSS");
  }

  private async moveFunds(
    wallet: WalletAggregateRoot,
    route: "deposits" | "withdrawals",
    operation: OperationEntity,
  ): Promise<Output<void | IError>> {
    const link = await this.findLink(wallet);
    if (!link) return Output.fail(WALLET_NOT_LINKED);

    const sent = await this.post(
      `/wallets/${link.remoteWalletId}/${route}`,
      { money: { amount: toRemoteAmount(operation.funds), currency: CURRENCY } },
      `${PROVIDER_ID}:${route}:${operation.id.value}`,
    );
    if (sent.isFailure) return Output.fail(sent.result as IError);
    return this.settled(route, sent.result as RemoteResponse, wallet);
  }

  private async wager(
    wallet: WalletAggregateRoot,
    reserve: ReserveEntity,
    kind: "BET" | "WIN" | "LOSS",
    money?: MoneyValueObject,
  ): Promise<Output<void | IError>> {
    const link = await this.findLink(wallet);
    if (!link) return Output.fail(WALLET_NOT_LINKED);

    const betId = reserve.betId.value;
    const externalTransactionId = `${kind.toLowerCase()}:${betId}`;
    const sent = await this.post(
      "/wagering/transactions",
      {
        providerId: PROVIDER_ID,
        externalTransactionId,
        playerId: link.remotePlayerId,
        walletId: link.remoteWalletId,
        roundId: reserve.roundId.value,
        gameId: GAME_ID,
        kind,
        money: { amount: money ? toRemoteAmount(money) : "0.00", currency: CURRENCY },
        // The API accepts a reference only on WIN (LOSS cannot reference anything).
        ...(kind === "WIN" ? { referenceExternalTransactionId: `bet:${betId}` } : {}),
      },
      `${PROVIDER_ID}:${externalTransactionId}`,
    );
    if (sent.isFailure) return Output.fail(sent.result as IError);
    return this.settled(kind, sent.result as RemoteResponse, wallet);
  }

  /** 200 (replay), 201 (new) and 202 (pending reference, applied later by the API) are accepted. */
  private settled(
    operation: string,
    { status, body }: RemoteResponse,
    wallet: WalletAggregateRoot,
  ): Output<void | IError> {
    if (status === 200 || status === 201 || status === 202) {
      const remote = (body.balance as { amount?: string } | null | undefined)?.amount;
      const expected = toRemoteAmount(wallet.availableFunds);
      if (status === 201 && remote && remote !== expected) {
        this.logger.warn(
          `Balance drift after ${operation} (wallet=${wallet.id.value}): api=${remote} local available=${expected}`,
        );
      }
      return Output.success();
    }
    if (status === 422 && body.failureCode === "INSUFFICIENT_FUNDS") {
      return Output.fail(INSUFFICIENT_FUNDS);
    }
    return this.rejected(operation, status, body);
  }

  private rejected(
    operation: string,
    status: number,
    body: Record<string, unknown>,
  ): Output<IError> {
    if (status >= 500) return Output.fail(WALLET_API_UNAVAILABLE);
    const code = body.failureCode ?? body.code ?? status;
    this.logger.warn(`Wallet API rejected ${operation}: ${status} ${String(code)}`);
    return Output.fail({
      message: `Wallet API rejected the ${operation} (${String(code)}).`,
      statusCode: 502,
    });
  }

  private findLink(wallet: WalletAggregateRoot) {
    return this.prisma.remoteWalletLink.findUnique({ where: { walletId: wallet.id.value } });
  }

  private async post(
    path: string,
    payload: unknown,
    idempotencyKey?: string,
  ): Promise<Output<RemoteResponse> | Output<IError>> {
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const raw = await response.text();
      const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
      return Output.success({ status: response.status, body });
    } catch (error) {
      this.logger.error(`Wallet API call failed: POST ${path}`, error as Error);
      return Output.fail(WALLET_API_UNAVAILABLE);
    }
  }
}
