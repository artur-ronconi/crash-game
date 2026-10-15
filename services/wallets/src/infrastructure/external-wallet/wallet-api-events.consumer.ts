import {
  DeleteMessageCommand,
  type Message,
  ReceiveMessageCommand,
  type SQSClient,
} from "@aws-sdk/client-sqs";
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { type IRealTimeDb, REAL_TIME_DB } from "@crash/real-time-db";

import { WalletBalanceStore } from "../nosql/wallet-balance.store";
import { EXTERNAL_WALLET_CONFIG, type ExternalWalletConfig } from "./external-wallet.config";
import {
  fromRemoteAmount,
  type IntegrationEventEnvelope,
  PROVIDER_ID,
  type WagerTransactionEventData,
  type WalletBalanceChangedData,
} from "./external-wallet.contract";
import { ExternalWalletRepository } from "./external-wallet.repository";
import { QueueUrls, WALLET_API_SQS } from "./sqs.client";

const WAIT_TIME_SECONDS = 20;
const MAX_MESSAGES = 10;
/** After this many deliveries a failing message is logged and dropped, so it cannot block its FIFO group forever. */
const MAX_RECEIVES = 5;
const INBOX_TTL_SECONDS = 86_400;

export type Verdict = "processed" | "ignored" | "duplicate" | "retry" | "dropped";

/**
 * Consumes the events the Wallet API publishes from its outbox (wagering-events.fifo).
 * SQS only delivers on request, so this long-polls the queue:
 *
 * - WalletBalanceChanged of one of our wallets → the balance cache the games service
 *   reads to accept bets. Any change made on the API (a settlement, a deposit through
 *   another channel) reaches this side this way.
 * - WagerTransactionRejected of our provider → logged with the reason (a WIN or LOSS
 *   sent through the queue has no caller waiting for the answer).
 * - Anything else (other providers, other wallets, unknown types) → acknowledged and ignored.
 *
 * Delivery is at-least-once: duplicates are dropped by eventId. A message is deleted only
 * after it was handled; on failure it comes back after the visibility timeout.
 */
@Injectable()
export class WalletApiEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WalletApiEventsConsumer.name);
  private readonly queues: QueueUrls;
  private running = false;
  private loop: Promise<void> | null = null;

  constructor(
    @Inject(WALLET_API_SQS) private readonly sqs: SQSClient,
    @Inject(EXTERNAL_WALLET_CONFIG) private readonly config: ExternalWalletConfig,
    @Inject(REAL_TIME_DB) private readonly db: IRealTimeDb,
    private readonly links: ExternalWalletRepository,
    private readonly balanceStore: WalletBalanceStore,
  ) {
    this.queues = new QueueUrls(sqs);
  }

  onApplicationBootstrap(): void {
    this.running = true;
    this.loop = this.poll();
    this.logger.log(`Consuming Wallet API events from ${this.config.queues.events}.`);
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  private async poll(): Promise<void> {
    while (this.running) {
      let messages: Message[] = [];
      try {
        const received = await this.sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: await this.queues.resolve(this.config.queues.events),
            MaxNumberOfMessages: MAX_MESSAGES,
            WaitTimeSeconds: WAIT_TIME_SECONDS,
            MessageSystemAttributeNames: ["ApproximateReceiveCount"],
          }),
        );
        messages = received.Messages ?? [];
      } catch (error) {
        if (!this.running) break;
        this.logger.warn(`Receive from ${this.config.queues.events} failed: ${(error as Error).message}`);
        await Bun.sleep(2_000);
        continue;
      }
      // Sequential: keeps the order of each wallet's events (one FIFO group per wallet).
      for (const message of messages) await this.handle(message);
    }
  }

  /** Handles one message and deletes it unless it should be retried. Exposed for tests. */
  async handle(message: Message): Promise<Verdict> {
    let verdict: Verdict;
    try {
      verdict = await this.process(message);
    } catch (error) {
      const receives = Number(message.Attributes?.ApproximateReceiveCount ?? "1");
      if (receives < MAX_RECEIVES) {
        this.logger.warn(`Event ${message.MessageId} failed (attempt ${receives}), will retry: ${(error as Error).message}`);
        return "retry";
      }
      this.logger.error(`Event ${message.MessageId} dropped after ${receives} attempts: ${(error as Error).message}`);
      verdict = "dropped";
    }

    await this.sqs.send(
      new DeleteMessageCommand({
        QueueUrl: await this.queues.resolve(this.config.queues.events),
        ReceiptHandle: message.ReceiptHandle,
      }),
    );
    return verdict;
  }

  private async process(message: Message): Promise<Verdict> {
    const event = parse(message.Body);
    if (!event) return "ignored";

    const inboxKey = `inbox:wallet-api:${event.eventId}`;
    if (await this.db.exists(inboxKey)) return "duplicate";

    const verdict = await this.dispatch(event);
    await this.db.set(inboxKey, "1", INBOX_TTL_SECONDS);
    return verdict;
  }

  private async dispatch(event: IntegrationEventEnvelope): Promise<Verdict> {
    switch (event.eventType) {
      case "WalletBalanceChanged": {
        const data = event.data as unknown as WalletBalanceChangedData;
        const link = await this.links.findByWalletId(data.walletId);
        if (!link) return "ignored";
        await this.balanceStore.setIfNewer(
          link.userId,
          fromRemoteAmount(data.balanceAfter.amount),
          data.walletVersion,
        );
        return "processed";
      }
      case "WagerTransactionRejected": {
        const data = event.data as unknown as WagerTransactionEventData;
        if (data.providerId !== PROVIDER_ID) return "ignored";
        this.logger.error(
          `Wallet API rejected ${data.kind} ${data.externalTransactionId} (wallet=${data.walletId}): ${data.failureCode}`,
        );
        return "processed";
      }
      case "WagerTransactionProcessed":
      case "WagerTransactionPendingReference": {
        const data = event.data as unknown as WagerTransactionEventData;
        if (data.providerId !== PROVIDER_ID) return "ignored";
        this.logger.log(`${data.kind} ${data.externalTransactionId} → ${data.status}`);
        return "processed";
      }
      default:
        return "ignored";
    }
  }
}

function parse(body: string | undefined): IntegrationEventEnvelope | null {
  try {
    const event = JSON.parse(body ?? "") as IntegrationEventEnvelope;
    if (typeof event?.eventId !== "string" || typeof event.eventType !== "string") return null;
    if (typeof event.data !== "object" || event.data === null) return null;
    return event;
  } catch {
    return null;
  }
}
