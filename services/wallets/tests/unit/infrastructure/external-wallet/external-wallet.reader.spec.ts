import { describe, expect, it } from "bun:test";
import { Output } from "ddd-tool-kit";

import {
  ExternalWalletReader,
  type ExternalWalletView,
  operationType,
} from "../../../../src/infrastructure/external-wallet/external-wallet.reader";
import type { WalletApiClient } from "../../../../src/infrastructure/external-wallet/wallet-api.client";
import { LINK, REMOTE_WALLET_ID, USER_ID } from "./fakes";

const KINDS: Record<string, string> = { t1: "OPENING", t2: "BET", t3: "WIN", t4: "WITHDRAWAL" };

function fakeApi(calls: string[] = []) {
  return {
    getWallet: async () => {
      calls.push("wallet");
      return Output.success({ id: REMOTE_WALLET_ID, playerId: "p", balance: { amount: "515.50", currency: "BRL" }, version: 5 });
    },
    getLedger: async () => {
      calls.push("ledger");
      return Output.success([
        { id: "e000000000000004", transactionId: "t4", direction: "DEBIT", money: { amount: "10.00", currency: "BRL" }, createdAt: "2026-10-15T12:04:00.000Z" },
        { id: "e000000000000003", transactionId: "t3", direction: "CREDIT", money: { amount: "35.50", currency: "BRL" }, createdAt: "2026-10-15T12:03:00.000Z" },
        { id: "e000000000000002", transactionId: "t2", direction: "DEBIT", money: { amount: "10.00", currency: "BRL" }, createdAt: "2026-10-15T12:02:00.000Z" },
        { id: "e000000000000001", transactionId: "t1", direction: "CREDIT", money: { amount: "500.00", currency: "BRL" }, createdAt: "2026-10-15T12:01:00.000Z" },
      ]);
    },
    getTransactionKind: async (id: string) => KINDS[id] ?? null,
  } as unknown as WalletApiClient;
}

describe("ExternalWalletReader", () => {
  it("builds the wallet from the API: balance, no reserves, history from the ledger", async () => {
    const out = await new ExternalWalletReader(fakeApi()).read(LINK, { history: true });

    expect(out.isSuccess).toBe(true);
    const { wallet, version } = out.result as ExternalWalletView;
    expect(version).toBe(5);
    expect(wallet.id.value).toBe(REMOTE_WALLET_ID);
    expect(wallet.userId.value).toBe(USER_ID);
    expect(wallet.balance.cents).toBe(51_550n);
    expect(wallet.availableFunds.cents).toBe(51_550n);
    expect(wallet.reservedFunds.cents).toBe(0n);
    expect(wallet.historic.map((op) => [op.type.value, op.funds.cents])).toEqual([
      ["WITHDRAW", 1_000n],
      ["WIN", 3_550n],
      ["RESERVE", 1_000n],
      ["DEPOSIT", 50_000n],
    ]);
  });

  it("skips the ledger when the history is not needed", async () => {
    const calls: string[] = [];
    const out = await new ExternalWalletReader(fakeApi(calls)).read(LINK, { history: false });

    expect((out.result as ExternalWalletView).wallet.historic).toEqual([]);
    expect(calls).toEqual(["wallet"]);
  });

  it("propagates an unavailable API", async () => {
    const api = { getWallet: async () => Output.fail({ message: "down", statusCode: 503 }) } as unknown as WalletApiClient;
    const out = await new ExternalWalletReader(api).read(LINK, { history: true });
    expect((out.result as { statusCode: number }).statusCode).toBe(503);
  });
});

describe("operationType", () => {
  it("maps API kinds to the frontend's operation types", () => {
    expect(operationType("OPENING", "CREDIT")).toBe("DEPOSIT");
    expect(operationType("DEPOSIT", "CREDIT")).toBe("DEPOSIT");
    expect(operationType("WITHDRAWAL", "DEBIT")).toBe("WITHDRAW");
    expect(operationType("BET", "DEBIT")).toBe("RESERVE");
    expect(operationType("REFUND", "CREDIT")).toBe("WIN");
    expect(operationType("ROLLBACK", "DEBIT")).toBe("LOST");
    expect(operationType(null, "CREDIT")).toBe("WIN");
  });
});
