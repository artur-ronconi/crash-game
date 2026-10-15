import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { MoneyValueObject } from "@crash/domain";

import { fromRemoteAmount, toRemoteMoney } from "../../../../src/infrastructure/external-wallet/external-wallet.contract";
import { WalletApiClient } from "../../../../src/infrastructure/external-wallet/wallet-api.client";
import { CONFIG, LINK, REMOTE_WALLET_ID } from "./fakes";

const money = (cents: bigint) => MoneyValueObject.init({ value: cents }).result as MoneyValueObject;

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

const originalFetch = globalThis.fetch;
let calls: Call[] = [];

function respondWith(status: number, body: unknown) {
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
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

describe("money on the Wallet API", () => {
  it("converts cents to a 2-place decimal string and back", () => {
    expect(toRemoteMoney(money(0n))).toEqual({ amount: "0.00", currency: "BRL" });
    expect(toRemoteMoney(money(5n)).amount).toBe("0.05");
    expect(toRemoteMoney(money(12_345_678_901_234_567n)).amount).toBe("123456789012345.67");
    expect(fromRemoteAmount("520.16")).toBe(52_016n);
    expect(fromRemoteAmount("0.05")).toBe(5n);
  });

  it("refuses an amount that is not a 2-place decimal", () => {
    expect(() => fromRemoteAmount("10.5")).toThrow();
    expect(() => fromRemoteAmount("-1.00")).toThrow();
  });
});

describe("WalletApiClient", () => {
  it("creates the wallet with the initial balance", async () => {
    respondWith(201, { id: REMOTE_WALLET_ID, playerId: "p", balance: { amount: "500.00", currency: "BRL" }, version: 1 });

    const out = await new WalletApiClient(CONFIG).createWallet("p", money(50_000n));

    expect(out.isSuccess).toBe(true);
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://wallet-api.test/wallets" });
    expect(calls[0].body).toEqual({ playerId: "p", initialBalance: { amount: "500.00", currency: "BRL" } });
  });

  it("sends a BET with the bet's idempotency key and no reference", async () => {
    respondWith(201, { status: "PROCESSED" });

    const out = await new WalletApiClient(CONFIG).placeBet(LINK, {
      betId: "a1b2c3d4e5f6a7b8",
      roundId: "r1r2r3r4r5r6r7r8",
      amount: money(1_000n),
    });

    expect(out.isSuccess).toBe(true);
    expect(calls[0].url).toBe("http://wallet-api.test/wagering/transactions");
    expect(calls[0].headers["Idempotency-Key"]).toBe("crash-game:bet:a1b2c3d4e5f6a7b8");
    expect(calls[0].body).toEqual({
      providerId: "crash-game",
      externalTransactionId: "bet:a1b2c3d4e5f6a7b8",
      playerId: LINK.playerId,
      walletId: REMOTE_WALLET_ID,
      roundId: "r1r2r3r4r5r6r7r8",
      gameId: "crash",
      kind: "BET",
      money: { amount: "10.00", currency: "BRL" },
    });
  });

  it("deposits and withdraws on the wallet routes", async () => {
    respondWith(201, { status: "PROCESSED" });
    const client = new WalletApiClient(CONFIG);

    await client.deposit(LINK, money(5_000n), "key-1");
    await client.withdraw(LINK, money(100n), "key-2");

    expect(calls[0].url).toBe(`http://wallet-api.test/wallets/${REMOTE_WALLET_ID}/deposits`);
    expect(calls[0].headers["Idempotency-Key"]).toBe("key-1");
    expect(calls[0].body).toEqual({ money: { amount: "50.00", currency: "BRL" } });
    expect(calls[1].url).toBe(`http://wallet-api.test/wallets/${REMOTE_WALLET_ID}/withdrawals`);
  });

  it("accepts an idempotent replay (200)", async () => {
    respondWith(200, { status: "PROCESSED", idempotentReplay: true });
    const out = await new WalletApiClient(CONFIG).deposit(LINK, money(100n), "k");
    expect(out.isSuccess).toBe(true);
  });

  it("maps INSUFFICIENT_FUNDS to the domain 422", async () => {
    respondWith(422, { status: "REJECTED", failureCode: "INSUFFICIENT_FUNDS" });
    const out = await new WalletApiClient(CONFIG).withdraw(LINK, money(100n), "k");
    expect((out.result as { statusCode: number }).statusCode).toBe(422);
  });

  it("maps other refusals to 502 and 5xx or network errors to 503", async () => {
    respondWith(409, { code: "IDEMPOTENCY_CONFLICT" });
    expect(((await new WalletApiClient(CONFIG).deposit(LINK, money(100n), "k")).result as { statusCode: number }).statusCode).toBe(502);

    respondWith(503, { code: "TRANSIENT_FAILURE" });
    expect(((await new WalletApiClient(CONFIG).getWallet(REMOTE_WALLET_ID)).result as { statusCode: number }).statusCode).toBe(503);

    globalThis.fetch = mock(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(((await new WalletApiClient(CONFIG).getWallet(REMOTE_WALLET_ID)).result as { statusCode: number }).statusCode).toBe(503);
  });

  it("reads the ledger page and remembers transaction kinds", async () => {
    respondWith(200, { items: [{ id: "x" }], nextCursor: null });
    const client = new WalletApiClient(CONFIG);
    const ledger = await client.getLedger(REMOTE_WALLET_ID, 20);
    expect(calls[0].url).toBe(`http://wallet-api.test/wallets/${REMOTE_WALLET_ID}/ledger?limit=20`);
    expect(ledger.result).toEqual([{ id: "x" }]);

    respondWith(200, { kind: "WIN" });
    expect(await client.getTransactionKind("t1")).toBe("WIN");
    expect(await client.getTransactionKind("t1")).toBe("WIN");
    expect(calls).toHaveLength(2);
  });
});
