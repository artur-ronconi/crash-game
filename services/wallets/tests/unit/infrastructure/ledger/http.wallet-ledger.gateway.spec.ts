import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { DateValueObject, IdValueObject } from "ddd-tool-kit";
import { MoneyValueObject } from "@crash/domain";

import { OperationEntity } from "../../../../src/domain/entities/operation/operation.entity";
import { ReserveEntity } from "../../../../src/domain/entities/reserve/reserve.entity";
import { OperationTypeValueObject } from "../../../../src/domain/value-objects/operation-type/operation-type.value-object";
import { UserIdValueObject } from "../../../../src/domain/value-objects/user-id/user-id.value-object";
import { WalletAggregateRoot } from "../../../../src/domain/wallet.aggregate-root";
import type { PrismaService } from "../../../../src/infrastructure/database/prisma.service";
import {
  HttpWalletLedgerGateway,
  toRemoteAmount,
} from "../../../../src/infrastructure/ledger/http.wallet-ledger.gateway";

const USER_ID = "3ae7b3e4-8f10-4e3e-9e92-7b3fbd9e9c42";
const API_URL = "http://wallet-api.test/";
const REMOTE_WALLET_ID = "4f1c2a9be07d3e58";

const money = (cents: bigint) =>
  MoneyValueObject.init({ value: cents }).result as MoneyValueObject;

function buildWallet(balanceCents = 50_000n): WalletAggregateRoot {
  return WalletAggregateRoot.init({
    id: IdValueObject.getDefault(),
    userId: UserIdValueObject.init({ value: USER_ID }).result as UserIdValueObject,
    balance: money(balanceCents),
    reserveds: [],
    historic: [],
    createdAt: DateValueObject.getDefault(),
    updatedAt: DateValueObject.getDefault(),
  }).result as WalletAggregateRoot;
}

function buildReserve(cents: bigint): ReserveEntity {
  return ReserveEntity.init({
    funds: money(cents),
    betId: IdValueObject.getDefault(),
    roundId: IdValueObject.getDefault(),
  }).result as ReserveEntity;
}

function buildOperation(cents: bigint): OperationEntity {
  return OperationEntity.init({
    type: OperationTypeValueObject.deposit(),
    funds: money(cents),
    createdAt: DateValueObject.getDefault(),
  }).result as OperationEntity;
}

interface Link {
  walletId: string;
  remoteWalletId: string;
  remotePlayerId: string;
}

function fakePrisma(links: Link[] = []) {
  const store = new Map(links.map((l) => [l.walletId, l]));
  const prisma = {
    remoteWalletLink: {
      findUnique: mock(async ({ where }: { where: { walletId: string } }) =>
        store.get(where.walletId) ?? null,
      ),
      create: mock(async ({ data }: { data: Link }) => {
        store.set(data.walletId, data);
        return data;
      }),
    },
  };
  return { prisma: prisma as unknown as PrismaService, store, raw: prisma };
}

function linkFor(wallet: WalletAggregateRoot): Link {
  return {
    walletId: wallet.id.value,
    remoteWalletId: REMOTE_WALLET_ID,
    remotePlayerId: `${USER_ID}:${wallet.id.value}`,
  };
}

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

const originalFetch = globalThis.fetch;
let calls: Captured[] = [];

function respondWith(status: number, body: unknown) {
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("toRemoteAmount", () => {
  it("formats cents as a decimal string with exactly 2 places", () => {
    expect(toRemoteAmount(money(0n))).toBe("0.00");
    expect(toRemoteAmount(money(5n))).toBe("0.05");
    expect(toRemoteAmount(money(50_000n))).toBe("500.00");
    expect(toRemoteAmount(money(12_345_678_901_234_567n))).toBe("123456789012345.67");
  });
});

describe("HttpWalletLedgerGateway", () => {
  describe("open", () => {
    it("creates the API wallet with the available funds and stores the link", async () => {
      const wallet = buildWallet(50_000n);
      const { prisma, store } = fakePrisma();
      respondWith(201, { id: REMOTE_WALLET_ID, balance: { amount: "500.00", currency: "BRL" } });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).open(wallet);

      expect(out.isSuccess).toBe(true);
      expect(calls[0].url).toBe("http://wallet-api.test/wallets");
      expect(calls[0].body).toEqual({
        playerId: `${USER_ID}:${wallet.id.value}`,
        initialBalance: { amount: "500.00", currency: "BRL" },
      });
      expect(store.get(wallet.id.value)?.remoteWalletId).toBe(REMOTE_WALLET_ID);
    });

    it("does nothing when the wallet is already linked", async () => {
      const wallet = buildWallet();
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(201, {});

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).open(wallet);

      expect(out.isSuccess).toBe(true);
      expect(calls).toHaveLength(0);
    });

    it("fails with 502 and stores no link when the API refuses", async () => {
      const wallet = buildWallet();
      const { prisma, store } = fakePrisma();
      respondWith(409, { code: "WALLET_ALREADY_EXISTS" });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).open(wallet);

      expect(out.isFailure).toBe(true);
      expect((out.result as { statusCode: number }).statusCode).toBe(502);
      expect(store.size).toBe(0);
    });
  });

  describe("placeBet", () => {
    it("sends a BET with a stable idempotency key", async () => {
      const wallet = buildWallet();
      const reserve = buildReserve(1_000n);
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(201, { status: "PROCESSED", balance: { amount: "490.00", currency: "BRL" } });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).placeBet(wallet, reserve);

      expect(out.isSuccess).toBe(true);
      expect(calls[0].url).toBe("http://wallet-api.test/wagering/transactions");
      expect(calls[0].headers["Idempotency-Key"]).toBe(`crash-game:bet:${reserve.betId.value}`);
      expect(calls[0].body).toEqual({
        providerId: "crash-game",
        externalTransactionId: `bet:${reserve.betId.value}`,
        playerId: `${USER_ID}:${wallet.id.value}`,
        walletId: REMOTE_WALLET_ID,
        roundId: reserve.roundId.value,
        gameId: "crash",
        kind: "BET",
        money: { amount: "10.00", currency: "BRL" },
      });
    });

    it("maps INSUFFICIENT_FUNDS to the domain 422", async () => {
      const wallet = buildWallet();
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(422, { status: "REJECTED", failureCode: "INSUFFICIENT_FUNDS" });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).placeBet(
        wallet,
        buildReserve(1_000n),
      );

      expect(out.isFailure).toBe(true);
      expect((out.result as { statusCode: number }).statusCode).toBe(422);
    });

    it("fails with 409 when the wallet was never linked", async () => {
      const { prisma } = fakePrisma();
      respondWith(201, {});

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).placeBet(
        buildWallet(),
        buildReserve(1_000n),
      );

      expect(out.isFailure).toBe(true);
      expect((out.result as { statusCode: number }).statusCode).toBe(409);
      expect(calls).toHaveLength(0);
    });
  });

  describe("settlement", () => {
    it("settleWin sends a WIN of the payout referencing the BET", async () => {
      const wallet = buildWallet();
      const reserve = buildReserve(1_000n);
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(201, { status: "PROCESSED" });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).settleWin(
        wallet,
        reserve,
        money(2_500n),
      );

      expect(out.isSuccess).toBe(true);
      expect(calls[0].body.kind).toBe("WIN");
      expect(calls[0].body.money).toEqual({ amount: "25.00", currency: "BRL" });
      expect(calls[0].body.referenceExternalTransactionId).toBe(`bet:${reserve.betId.value}`);
      expect(calls[0].headers["Idempotency-Key"]).toBe(`crash-game:win:${reserve.betId.value}`);
    });

    it("settleLoss sends a LOSS of 0.00 without reference", async () => {
      const wallet = buildWallet();
      const reserve = buildReserve(1_000n);
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(201, { status: "PROCESSED" });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).settleLoss(wallet, reserve);

      expect(out.isSuccess).toBe(true);
      expect(calls[0].body.kind).toBe("LOSS");
      expect(calls[0].body.money).toEqual({ amount: "0.00", currency: "BRL" });
      expect(calls[0].body.externalTransactionId).toBe(`loss:${reserve.betId.value}`);
      expect(calls[0].body).not.toHaveProperty("referenceExternalTransactionId");
    });

    it("accepts an idempotent replay (200) and a pending reference (202)", async () => {
      const wallet = buildWallet();
      const { prisma } = fakePrisma([linkFor(wallet)]);
      const gateway = new HttpWalletLedgerGateway(API_URL, prisma);

      respondWith(200, { status: "PROCESSED", idempotentReplay: true });
      expect((await gateway.settleLoss(wallet, buildReserve(100n))).isSuccess).toBe(true);

      respondWith(202, { status: "PENDING_REFERENCE", balance: null });
      expect((await gateway.settleLoss(wallet, buildReserve(100n))).isSuccess).toBe(true);
    });
  });

  describe("cashier", () => {
    it("deposit posts to /deposits keyed by the operation id", async () => {
      const wallet = buildWallet();
      const operation = buildOperation(5_000n);
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(201, { status: "PROCESSED" });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).deposit(wallet, operation);

      expect(out.isSuccess).toBe(true);
      expect(calls[0].url).toBe(`http://wallet-api.test/wallets/${REMOTE_WALLET_ID}/deposits`);
      expect(calls[0].headers["Idempotency-Key"]).toBe(`crash-game:deposits:${operation.id.value}`);
      expect(calls[0].body).toEqual({ money: { amount: "50.00", currency: "BRL" } });
    });

    it("withdraw posts to /withdrawals", async () => {
      const wallet = buildWallet();
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(201, { status: "PROCESSED" });

      await new HttpWalletLedgerGateway(API_URL, prisma).withdraw(wallet, buildOperation(100n));

      expect(calls[0].url).toBe(`http://wallet-api.test/wallets/${REMOTE_WALLET_ID}/withdrawals`);
    });
  });

  describe("failures", () => {
    it("maps 5xx to 503", async () => {
      const wallet = buildWallet();
      const { prisma } = fakePrisma([linkFor(wallet)]);
      respondWith(503, { code: "TRANSIENT_FAILURE" });

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).placeBet(
        wallet,
        buildReserve(100n),
      );

      expect((out.result as { statusCode: number }).statusCode).toBe(503);
    });

    it("maps a network error to 503", async () => {
      const wallet = buildWallet();
      const { prisma } = fakePrisma([linkFor(wallet)]);
      globalThis.fetch = mock(async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch;

      const out = await new HttpWalletLedgerGateway(API_URL, prisma).placeBet(
        wallet,
        buildReserve(100n),
      );

      expect((out.result as { statusCode: number }).statusCode).toBe(503);
    });
  });
});
