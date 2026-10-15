import { Inject, Injectable } from "@nestjs/common";
import { type IRealTimeDb, REAL_TIME_DB } from "@crash/real-time-db";

import { WalletAggregateRoot } from "../../domain/wallet.aggregate-root";

export interface WalletState {
  balanceCents: string;
  availableCents: string;
  /** External mode only: the API's wallet version this state was taken from. */
  version?: number;
}

const key = (userId: string) => `wallet:state:${userId}`;

@Injectable()
export class WalletBalanceStore {
  constructor(@Inject(REAL_TIME_DB) private readonly db: IRealTimeDb) {}

  async set(wallet: WalletAggregateRoot): Promise<void> {
    const state: WalletState = {
      balanceCents: wallet.balance.toCentsString(),
      availableCents: wallet.availableFunds.toCentsString(),
    };
    await this.db.set(key(wallet.userId.value), JSON.stringify(state));
  }

  /**
   * External mode: the balance comes from the Wallet API, written both by reads and by
   * WalletBalanceChanged events. Keeps whichever is newest by the API's wallet version,
   * so a late read never overwrites a newer event (or the other way round).
   */
  async setIfNewer(userId: string, balanceCents: bigint, version: number): Promise<void> {
    const current = await this.get(userId);
    if (current?.version !== undefined && current.version >= version) return;

    const state: WalletState = {
      balanceCents: balanceCents.toString(),
      availableCents: balanceCents.toString(),
      version,
    };
    await this.db.set(key(userId), JSON.stringify(state));
  }

  async get(userId: string): Promise<WalletState | null> {
    const raw = await this.db.get(key(userId));
    if (!raw) return null;
    return JSON.parse(raw) as WalletState;
  }
}
