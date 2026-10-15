import { describe, expect, it } from "bun:test";
import type { Message, SQSClient } from "@aws-sdk/client-sqs";

import { WalletApiEventsConsumer } from "../../../../src/infrastructure/external-wallet/wallet-api-events.consumer";
import { WalletBalanceStore } from "../../../../src/infrastructure/nosql/wallet-balance.store";
import { CONFIG, fakeSqs, InMemoryExternalWallets, InMemoryRealTimeDb, LINK, REMOTE_WALLET_ID, USER_ID } from "./fakes";

function setup() {
  const { client, sent } = fakeSqs();
  const db = new InMemoryRealTimeDb();
  const balanceStore = new WalletBalanceStore(db);
  const consumer = new WalletApiEventsConsumer(
    client as unknown as SQSClient,
    CONFIG,
    db,
    new InMemoryExternalWallets([LINK]).asRepository(),
    balanceStore,
  );
  const deletes = () => sent.filter((s) => s.name === "DeleteMessageCommand").length;
  return { consumer, balanceStore, db, deletes };
}

let seq = 0;
function message(eventType: string, data: Record<string, unknown>, extra: Partial<Message> = {}): Message {
  seq += 1;
  return {
    MessageId: `m${seq}`,
    ReceiptHandle: `rh${seq}`,
    Body: JSON.stringify({
      eventId: `e${seq}`,
      eventType,
      aggregateId: REMOTE_WALLET_ID,
      correlationId: "c",
      occurredAt: new Date().toISOString(),
      version: 1,
      data,
    }),
    ...extra,
  };
}

const balanceChanged = (amount: string, walletVersion: number, walletId = REMOTE_WALLET_ID) =>
  message("WalletBalanceChanged", {
    walletId,
    transactionId: "t",
    direction: "CREDIT",
    money: { amount: "1.00", currency: "BRL" },
    balanceBefore: { amount: "0.00", currency: "BRL" },
    balanceAfter: { amount, currency: "BRL" },
    walletVersion,
  });

describe("WalletApiEventsConsumer", () => {
  it("writes the balance of one of our wallets from WalletBalanceChanged, then deletes the message", async () => {
    const { consumer, balanceStore, deletes } = setup();

    expect(await consumer.handle(balanceChanged("520.16", 4))).toBe("processed");

    expect(await balanceStore.get(USER_ID)).toEqual({ balanceCents: "52016", availableCents: "52016", version: 4 });
    expect(deletes()).toBe(1);
  });

  it("never lets an older wallet version overwrite a newer balance", async () => {
    const { consumer, balanceStore } = setup();

    await consumer.handle(balanceChanged("300.00", 7));
    await consumer.handle(balanceChanged("999.00", 6));

    expect((await balanceStore.get(USER_ID))?.balanceCents).toBe("30000");
  });

  it("drops a redelivered event by eventId", async () => {
    const { consumer, deletes } = setup();
    const event = balanceChanged("10.00", 2);

    expect(await consumer.handle(event)).toBe("processed");
    expect(await consumer.handle(event)).toBe("duplicate");
    expect(deletes()).toBe(2);
  });

  it("ignores (and deletes) other wallets, other providers, unknown types and garbage", async () => {
    const { consumer, balanceStore, deletes } = setup();

    expect(await consumer.handle(balanceChanged("1.00", 1, "otherwallet00000"))).toBe("ignored");
    expect(
      await consumer.handle(message("WagerTransactionRejected", { providerId: "provider-a", kind: "BET" })),
    ).toBe("ignored");
    expect(await consumer.handle(message("SomethingNew", {}))).toBe("ignored");
    expect(await consumer.handle({ MessageId: "x", ReceiptHandle: "x", Body: "not json" })).toBe("ignored");

    expect(await balanceStore.get(USER_ID)).toBeNull();
    expect(deletes()).toBe(4);
  });

  it("records our rejected settlements", async () => {
    const { consumer } = setup();
    const rejected = message("WagerTransactionRejected", {
      providerId: "crash-game",
      kind: "WIN",
      externalTransactionId: "win:b1",
      walletId: REMOTE_WALLET_ID,
      failureCode: "REFERENCE_NOT_PROCESSED",
    });
    expect(await consumer.handle(rejected)).toBe("processed");
  });

  it("keeps a failing message for retry, and drops it after too many attempts", async () => {
    const { consumer, db, deletes } = setup();
    db.set = async () => {
      throw new Error("redis down");
    };

    const first = balanceChanged("1.00", 1, REMOTE_WALLET_ID);
    first.Attributes = { ApproximateReceiveCount: "1" };
    expect(await consumer.handle(first)).toBe("retry");
    expect(deletes()).toBe(0);

    const last = balanceChanged("1.00", 1, REMOTE_WALLET_ID);
    last.Attributes = { ApproximateReceiveCount: "5" };
    expect(await consumer.handle(last)).toBe("dropped");
    expect(deletes()).toBe(1);
  });
});
