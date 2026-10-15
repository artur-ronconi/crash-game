import { SendMessageCommand, type SQSClient } from "@aws-sdk/client-sqs";
import { Inject, Injectable } from "@nestjs/common";
import type { MoneyValueObject } from "@crash/domain";

import { EXTERNAL_WALLET_CONFIG, type ExternalWalletConfig } from "./external-wallet.config";
import { GAME_ID, PROVIDER_ID, toRemoteMoney, wagerIds } from "./external-wallet.contract";
import type { ExternalWalletLink } from "./external-wallet.repository";
import { QueueUrls, WALLET_API_SQS } from "./sqs.client";

export interface Settlement {
  kind: "WIN" | "LOSS";
  betId: string;
  roundId: string;
  /** WIN: stake + profit. LOSS: zero. */
  amount: MoneyValueObject;
}

/**
 * Sends WIN and LOSS to the API's input queue. Settlements need guaranteed delivery,
 * not an immediate answer: the queue keeps them while the API is down, and the API's
 * consumer retries, deduplicates (inbox by messageId) and dead-letters on its own.
 */
@Injectable()
export class WagerQueuePublisher {
  private readonly queues: QueueUrls;

  constructor(
    @Inject(WALLET_API_SQS) private readonly sqs: SQSClient,
    @Inject(EXTERNAL_WALLET_CONFIG) private readonly config: ExternalWalletConfig,
  ) {
    this.queues = new QueueUrls(sqs);
  }

  /** Throws when the message could not be enqueued. */
  async publish(link: ExternalWalletLink, settlement: Settlement): Promise<void> {
    const { externalTransactionId, idempotencyKey } = wagerIds(settlement.kind, settlement.betId);
    const message = {
      // Stable across retries: the API's inbox drops repeats of the same messageId.
      messageId: idempotencyKey,
      type: "WagerTransactionRequested",
      occurredAt: new Date().toISOString(),
      data: {
        providerId: PROVIDER_ID,
        externalTransactionId,
        idempotencyKey,
        playerId: link.playerId,
        walletId: link.walletId,
        roundId: settlement.roundId,
        gameId: GAME_ID,
        kind: settlement.kind,
        money: toRemoteMoney(settlement.amount),
        // The API accepts a reference only on WIN (LOSS cannot reference anything).
        ...(settlement.kind === "WIN"
          ? { referenceExternalTransactionId: wagerIds("BET", settlement.betId).externalTransactionId }
          : {}),
      },
    };

    await this.sqs.send(
      new SendMessageCommand({
        QueueUrl: await this.queues.resolve(this.config.queues.wagerTransactions),
        MessageBody: JSON.stringify(message),
        // One group per wallet keeps its transactions in order.
        MessageGroupId: link.walletId,
        MessageDeduplicationId: idempotencyKey,
      }),
    );
  }
}
