import { describe, expect, it } from "bun:test";
import type { SQSClient } from "@aws-sdk/client-sqs";
import { MoneyValueObject } from "@crash/domain";

import { WagerQueuePublisher } from "../../../../src/infrastructure/external-wallet/wager-queue.publisher";
import { CONFIG, fakeSqs, LINK, REMOTE_WALLET_ID } from "./fakes";

const money = (cents: bigint) => MoneyValueObject.init({ value: cents }).result as MoneyValueObject;

function lastMessage(sent: { name: string; input: Record<string, unknown> }[]) {
  const send = sent.filter((s) => s.name === "SendMessageCommand").at(-1)!;
  return { input: send.input, body: JSON.parse(String(send.input.MessageBody)) };
}

describe("WagerQueuePublisher", () => {
  it("sends a WIN referencing the BET to the input queue, grouped by wallet", async () => {
    const { client, sent } = fakeSqs();
    const publisher = new WagerQueuePublisher(client as unknown as SQSClient, CONFIG);

    await publisher.publish(LINK, { kind: "WIN", betId: "a1b2c3d4e5f6a7b8", roundId: "r1", amount: money(2_550n) });

    const { input, body } = lastMessage(sent);
    expect(input.QueueUrl).toBe("http://sqs.test/000000000000/wager-transactions.fifo");
    expect(input.MessageGroupId).toBe(REMOTE_WALLET_ID);
    expect(input.MessageDeduplicationId).toBe("crash-game:win:a1b2c3d4e5f6a7b8");
    expect(body).toMatchObject({
      messageId: "crash-game:win:a1b2c3d4e5f6a7b8",
      type: "WagerTransactionRequested",
      data: {
        providerId: "crash-game",
        externalTransactionId: "win:a1b2c3d4e5f6a7b8",
        idempotencyKey: "crash-game:win:a1b2c3d4e5f6a7b8",
        playerId: LINK.playerId,
        walletId: REMOTE_WALLET_ID,
        roundId: "r1",
        gameId: "crash",
        kind: "WIN",
        money: { amount: "25.50", currency: "BRL" },
        referenceExternalTransactionId: "bet:a1b2c3d4e5f6a7b8",
      },
    });
  });

  it("sends a LOSS of 0.00 without reference", async () => {
    const { client, sent } = fakeSqs();
    const publisher = new WagerQueuePublisher(client as unknown as SQSClient, CONFIG);

    await publisher.publish(LINK, { kind: "LOSS", betId: "a1b2c3d4e5f6a7b8", roundId: "r1", amount: MoneyValueObject.zero() });

    const { body } = lastMessage(sent);
    expect(body.data.kind).toBe("LOSS");
    expect(body.data.money).toEqual({ amount: "0.00", currency: "BRL" });
    expect(body.data).not.toHaveProperty("referenceExternalTransactionId");
  });

  it("resolves the queue URL only once", async () => {
    const { client, sent } = fakeSqs();
    const publisher = new WagerQueuePublisher(client as unknown as SQSClient, CONFIG);

    await publisher.publish(LINK, { kind: "LOSS", betId: "b1", roundId: "r1", amount: MoneyValueObject.zero() });
    await publisher.publish(LINK, { kind: "LOSS", betId: "b2", roundId: "r1", amount: MoneyValueObject.zero() });

    expect(sent.filter((s) => s.name === "GetQueueUrlCommand")).toHaveLength(1);
  });
});
