import { describe, expect, it, mock } from "bun:test";
import type { MoneyValueObject } from "@crash/domain";
import { DateValueObject, IdValueObject, Output } from "ddd-tool-kit";
import { MoneyValueObject as Money } from "@crash/domain";

import { ExternalCreateWalletService } from "../../../src/application/services/create-wallet/external-create-wallet.service";
import { ExternalDepositService } from "../../../src/application/services/deposit/external-deposit.service";
import { ExternalGetMyWalletService } from "../../../src/application/services/get-my-wallet/external-get-my-wallet.service";
import { ExternalReserveFundsService } from "../../../src/application/services/reserve-funds/external-reserve-funds.service";
import { ExternalSettleCashedOutService } from "../../../src/application/services/settle-cashed-out/external-settle-cashed-out.service";
import { ExternalSettleCrashedService } from "../../../src/application/services/settle-crashed/external-settle-crashed.service";
import { ExternalWithdrawService } from "../../../src/application/services/withdraw/external-withdraw.service";
import { UserIdValueObject } from "../../../src/domain/value-objects/user-id/user-id.value-object";
import { WalletAggregateRoot } from "../../../src/domain/wallet.aggregate-root";
import type { ExternalWalletReader } from "../../../src/infrastructure/external-wallet/external-wallet.reader";
import type { Settlement, WagerQueuePublisher } from "../../../src/infrastructure/external-wallet/wager-queue.publisher";
import type { WalletApiClient } from "../../../src/infrastructure/external-wallet/wallet-api.client";
import { WalletBalanceStore } from "../../../src/infrastructure/nosql/wallet-balance.store";
import {
  InMemoryExternalWallets,
  InMemoryRealTimeDb,
  LINK,
  REMOTE_WALLET_ID,
  USER_ID,
} from "../infrastructure/external-wallet/fakes";

const BET_ID = "a1b2c3d4e5f6a7b8";
const ROUND_ID = "r1r2r3r4r5r6r7r8";

function walletWith(balanceCents: bigint): WalletAggregateRoot {
  return WalletAggregateRoot.init({
    id: IdValueObject.init({ value: REMOTE_WALLET_ID }).result as IdValueObject,
    userId: UserIdValueObject.init({ value: USER_ID }).result as UserIdValueObject,
    balance: Money.init({ value: balanceCents }).result as MoneyValueObject,
    reserveds: [],
    historic: [],
    createdAt: DateValueObject.getDefault(),
    updatedAt: DateValueObject.getDefault(),
  }).result as WalletAggregateRoot;
}

function setup(links = new InMemoryExternalWallets([LINK])) {
  const api = {
    createWallet: mock(async () => Output.success({ id: REMOTE_WALLET_ID, playerId: "p", balance: { amount: "500.00", currency: "BRL" }, version: 1 })),
    deposit: mock(async () => Output.success()),
    withdraw: mock(async () => Output.success()),
    placeBet: mock(async () => Output.success()),
  };
  const reader = {
    read: mock(async () => Output.success({ wallet: walletWith(49_000n), version: 3 })),
  };
  const settlements: Settlement[] = [];
  const publisher = {
    publish: mock(async (_link: unknown, settlement: Settlement) => {
      settlements.push(settlement);
    }),
  };
  const balanceStore = new WalletBalanceStore(new InMemoryRealTimeDb());
  return {
    links,
    api,
    reader,
    publisher,
    settlements,
    balanceStore,
    apiClient: api as unknown as WalletApiClient,
    readerT: reader as unknown as ExternalWalletReader,
    publisherT: publisher as unknown as WagerQueuePublisher,
  };
}

describe("ExternalCreateWalletService", () => {
  it("opens the wallet on the API once and keeps only the link", async () => {
    const s = setup(new InMemoryExternalWallets());
    const service = new ExternalCreateWalletService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    const first = await service.execute({ userId: USER_ID });
    const second = await service.execute({ userId: USER_ID });

    expect((first.result as { wasCreated: boolean }).wasCreated).toBe(true);
    expect((second.result as { wasCreated: boolean }).wasCreated).toBe(false);
    expect(s.api.createWallet).toHaveBeenCalledTimes(1);
    const link = await s.links.findByUserId(USER_ID);
    expect(link?.walletId).toBe(REMOTE_WALLET_ID);
    expect(link?.playerId.startsWith(`${USER_ID}:`)).toBe(true);
    expect((await s.balanceStore.get(USER_ID))?.balanceCents).toBe("49000");
  });

  it("stores no link when the API refuses", async () => {
    const s = setup(new InMemoryExternalWallets());
    s.api.createWallet = mock(async () => Output.fail({ message: "down", statusCode: 503 })) as never;
    const service = new ExternalCreateWalletService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    const out = await service.execute({ userId: USER_ID });

    expect((out.result as { statusCode: number }).statusCode).toBe(503);
    expect(s.links.links.size).toBe(0);
  });
});

describe("ExternalGetMyWalletService", () => {
  it("returns 404 without a link and the API's wallet with one", async () => {
    const empty = setup(new InMemoryExternalWallets());
    const missing = await new ExternalGetMyWalletService(empty.links.asRepository(), empty.readerT, empty.balanceStore).execute({ userId: USER_ID });
    expect((missing.result as { statusCode: number }).statusCode).toBe(404);

    const s = setup();
    const out = await new ExternalGetMyWalletService(s.links.asRepository(), s.readerT, s.balanceStore).execute({ userId: USER_ID });
    expect((out.result as { wallet: WalletAggregateRoot }).wallet.balance.cents).toBe(49_000n);
  });
});

describe("External deposit and withdraw", () => {
  it("checks the amount range before calling the API", async () => {
    const s = setup();
    const service = new ExternalDepositService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    const out = await service.execute({ userId: USER_ID, amountCents: "99" });

    expect((out.result as { statusCode: number }).statusCode).toBe(422);
    expect(s.api.deposit).not.toHaveBeenCalled();
  });

  it("deposits with a fresh idempotency key and returns the API's wallet", async () => {
    const s = setup();
    const service = new ExternalDepositService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    const out = await service.execute({ userId: USER_ID, amountCents: "5000" });

    expect(out.isSuccess).toBe(true);
    const [, amount, key] = s.api.deposit.mock.calls[0] as unknown as [unknown, MoneyValueObject, string];
    expect(amount.cents).toBe(5_000n);
    expect(key).toMatch(/^crash-game:deposit:[A-Za-z0-9]{16}$/);
  });

  it("passes the API's insufficient funds through on withdraw", async () => {
    const s = setup();
    s.api.withdraw = mock(async () => Output.fail({ message: "Insufficient", statusCode: 422 })) as never;
    const service = new ExternalWithdrawService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    const out = await service.execute({ userId: USER_ID, amountCents: "100000" });

    expect((out.result as { statusCode: number }).statusCode).toBe(422);
  });
});

describe("ExternalReserveFundsService", () => {
  const input = { messageId: "m", userId: USER_ID, roundId: ROUND_ID, betId: BET_ID, amountCents: "1000" };

  it("places the BET and remembers the bet as pending", async () => {
    const s = setup();
    const service = new ExternalReserveFundsService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    const out = await service.execute(input);

    expect(out.isSuccess).toBe(true);
    expect(s.api.placeBet).toHaveBeenCalledTimes(1);
    expect(await s.links.hasPendingBet(BET_ID)).toBe(true);
    expect((await s.balanceStore.get(USER_ID))?.version).toBe(3);
  });

  it("does not call the API again for a redelivered bet", async () => {
    const s = setup();
    const service = new ExternalReserveFundsService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    await service.execute(input);
    await service.execute(input);

    expect(s.api.placeBet).toHaveBeenCalledTimes(1);
  });

  it("keeps nothing pending when the API refuses the BET", async () => {
    const s = setup();
    s.api.placeBet = mock(async () => Output.fail({ message: "Insufficient", statusCode: 422 })) as never;
    const service = new ExternalReserveFundsService(s.apiClient, s.links.asRepository(), s.readerT, s.balanceStore);

    const out = await service.execute(input);

    expect(out.isFailure).toBe(true);
    expect(await s.links.hasPendingBet(BET_ID)).toBe(false);
  });
});

describe("ExternalSettleCashedOutService", () => {
  const input = {
    messageId: "m",
    userId: USER_ID,
    roundId: ROUND_ID,
    betId: BET_ID,
    stakedAmountCents: "1000",
    netProfitCents: "1550",
  };

  it("sends a WIN of stake + profit and clears the pending bet", async () => {
    const s = setup();
    await s.links.addPendingBet({ betId: BET_ID, roundId: ROUND_ID, userId: USER_ID });
    const service = new ExternalSettleCashedOutService(s.links.asRepository(), s.publisherT, s.balanceStore);

    const out = await service.execute(input);

    expect(out.isSuccess).toBe(true);
    expect(s.settlements).toHaveLength(1);
    expect(s.settlements[0]).toMatchObject({ kind: "WIN", betId: BET_ID, roundId: ROUND_ID });
    expect(s.settlements[0].amount.cents).toBe(2_550n);
    expect(await s.links.hasPendingBet(BET_ID)).toBe(false);
  });

  it("still pays when the crash was handled first and the bet is no longer pending", async () => {
    const s = setup();
    const service = new ExternalSettleCashedOutService(s.links.asRepository(), s.publisherT, s.balanceStore);

    await service.execute(input);

    expect(s.settlements.map((x) => x.kind)).toEqual(["WIN"]);
  });

  it("fails with 503 when the queue is unreachable", async () => {
    const s = setup();
    s.publisher.publish = mock(async () => {
      throw new Error("sqs down");
    }) as never;
    const service = new ExternalSettleCashedOutService(s.links.asRepository(), s.publisherT, s.balanceStore);

    const out = await service.execute(input);

    expect((out.result as { statusCode: number }).statusCode).toBe(503);
  });
});

describe("ExternalSettleCrashedService", () => {
  it("sends a LOSS of 0.00 for each bet of the round still pending, and only for those", async () => {
    const s = setup();
    await s.links.addPendingBet({ betId: "bet0000000000001", roundId: ROUND_ID, userId: USER_ID });
    await s.links.addPendingBet({ betId: "bet0000000000002", roundId: ROUND_ID, userId: USER_ID });
    await s.links.addPendingBet({ betId: "bet0000000000003", roundId: "otherround000000", userId: USER_ID });
    const service = new ExternalSettleCrashedService(s.links.asRepository(), s.publisherT);

    const out = await service.execute({ messageId: "m", roundId: ROUND_ID });

    expect((out.result as { settledCount: number }).settledCount).toBe(2);
    expect(s.settlements.map((x) => [x.kind, x.betId, x.amount.cents])).toEqual([
      ["LOSS", "bet0000000000001", 0n],
      ["LOSS", "bet0000000000002", 0n],
    ]);
    expect([...s.links.pending.keys()]).toEqual(["bet0000000000003"]);
  });

  it("keeps a bet pending when its LOSS could not be enqueued", async () => {
    const s = setup();
    await s.links.addPendingBet({ betId: BET_ID, roundId: ROUND_ID, userId: USER_ID });
    s.publisher.publish = mock(async () => {
      throw new Error("sqs down");
    }) as never;
    const service = new ExternalSettleCrashedService(s.links.asRepository(), s.publisherT);

    const out = await service.execute({ messageId: "m", roundId: ROUND_ID });

    expect((out.result as { settledCount: number }).settledCount).toBe(0);
    expect(await s.links.hasPendingBet(BET_ID)).toBe(true);
  });
});
