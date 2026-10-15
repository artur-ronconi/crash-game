import type { IRealTimeDb } from "@crash/real-time-db";

import type { ExternalWalletConfig } from "../../../../src/infrastructure/external-wallet/external-wallet.config";
import type {
  ExternalWalletLink,
  ExternalWalletRepository,
  PendingBet,
} from "../../../../src/infrastructure/external-wallet/external-wallet.repository";

export const USER_ID = "3ae7b3e4-8f10-4e3e-9e92-7b3fbd9e9c42";
export const REMOTE_WALLET_ID = "4f1c2a9be07d3e58";
export const PLAYER_ID = `${USER_ID}:a1b2c3d4e5f6a7b8`;

export const CONFIG: ExternalWalletConfig = {
  apiUrl: "http://wallet-api.test",
  aws: { region: "us-east-1", endpoint: "http://sqs.test" },
  queues: { wagerTransactions: "wager-transactions.fifo", events: "wagering-events.fifo" },
};

export const LINK: ExternalWalletLink = {
  userId: USER_ID,
  walletId: REMOTE_WALLET_ID,
  playerId: PLAYER_ID,
  createdAt: new Date("2026-10-15T12:00:00.000Z"),
};

export class InMemoryRealTimeDb implements IRealTimeDb {
  readonly store = new Map<string, string>();
  async get(key: string) {
    return this.store.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.store.set(key, value);
  }
  async del(...keys: string[]) {
    for (const k of keys) this.store.delete(k);
  }
  async exists(key: string) {
    return this.store.has(key);
  }
}

/** Same public surface as ExternalWalletRepository, kept in memory. */
export class InMemoryExternalWallets {
  readonly links = new Map<string, ExternalWalletLink>();
  readonly pending = new Map<string, PendingBet>();

  constructor(links: ExternalWalletLink[] = []) {
    for (const link of links) this.links.set(link.userId, link);
  }

  async findByUserId(userId: string) {
    return this.links.get(userId) ?? null;
  }
  async findByWalletId(walletId: string) {
    return [...this.links.values()].find((l) => l.walletId === walletId) ?? null;
  }
  async create(link: Omit<ExternalWalletLink, "createdAt">) {
    if (!this.links.has(link.userId)) this.links.set(link.userId, { ...link, createdAt: new Date() });
    return this.links.get(link.userId) as ExternalWalletLink;
  }
  async addPendingBet(bet: PendingBet) {
    if (!this.pending.has(bet.betId)) this.pending.set(bet.betId, bet);
  }
  async hasPendingBet(betId: string) {
    return this.pending.has(betId);
  }
  async pendingBetsForRound(roundId: string) {
    return [...this.pending.values()].filter((b) => b.roundId === roundId);
  }
  async removePendingBet(betId: string) {
    this.pending.delete(betId);
  }

  asRepository(): ExternalWalletRepository {
    return this as unknown as ExternalWalletRepository;
  }
}

/** Records every command sent; answers GetQueueUrl and ReceiveMessage. */
export function fakeSqs(received: unknown[] = []) {
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      if (command.constructor.name === "GetQueueUrlCommand") {
        return { QueueUrl: `http://sqs.test/000000000000/${command.input.QueueName}` };
      }
      if (command.constructor.name === "ReceiveMessageCommand") return { Messages: received };
      return {};
    },
  };
  return { client, sent };
}
