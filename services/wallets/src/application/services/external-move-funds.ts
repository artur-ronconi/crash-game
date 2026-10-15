import { MoneyValueObject } from "@crash/domain";
import { type IError, IdValueObject, Output, throwFailOutput } from "ddd-tool-kit";

import { UserIdValueObject } from "../../domain/value-objects/user-id/user-id.value-object";
import { MAX_AMOUNT_CENTS, MIN_AMOUNT_CENTS, WalletAggregateRoot } from "../../domain/wallet.aggregate-root";
import { AMOUNT_OUT_OF_RANGE, WALLET_DOES_NOT_EXIST } from "../../domain/wallet.errors";
import type { ExternalWalletReader, ExternalWalletView } from "../../infrastructure/external-wallet/external-wallet.reader";
import type { ExternalWalletRepository } from "../../infrastructure/external-wallet/external-wallet.repository";
import type { WalletApiClient } from "../../infrastructure/external-wallet/wallet-api.client";
import type { WalletBalanceStore } from "../../infrastructure/nosql/wallet-balance.store";

export interface ExternalFundsDeps {
  api: WalletApiClient;
  links: ExternalWalletRepository;
  reader: ExternalWalletReader;
  balanceStore: WalletBalanceStore;
}

/**
 * Deposit or withdrawal in external mode. The amount range is this product's rule and is
 * checked here; whether the balance allows a withdrawal is decided by the Wallet API.
 */
export async function moveExternalFunds(
  deps: ExternalFundsDeps,
  operation: "deposit" | "withdraw",
  input: { userId: string; amountCents: string },
): Promise<Output<{ wallet: WalletAggregateRoot }> | Output<IError>> {
  const userIdOut = UserIdValueObject.init({ value: input.userId });
  if (userIdOut.isFailure) return throwFailOutput(userIdOut);

  const amountOut = MoneyValueObject.fromCents(input.amountCents);
  if (amountOut.isFailure) return throwFailOutput(amountOut);
  const amount = amountOut.result as MoneyValueObject;
  if (amount.cents < MIN_AMOUNT_CENTS || amount.cents > MAX_AMOUNT_CENTS) {
    return Output.fail(AMOUNT_OUT_OF_RANGE);
  }

  const link = await deps.links.findByUserId((userIdOut.result as UserIdValueObject).value);
  if (!link) return Output.fail(WALLET_DOES_NOT_EXIST);

  // One key per request: the API applies a retried call only once.
  const idempotencyKey = `crash-game:${operation}:${IdValueObject.getDefault().value}`;
  const moved =
    operation === "deposit"
      ? await deps.api.deposit(link, amount, idempotencyKey)
      : await deps.api.withdraw(link, amount, idempotencyKey);
  if (moved.isFailure) return throwFailOutput(moved);

  const view = await deps.reader.read(link, { history: true });
  if (view.isFailure) return throwFailOutput(view);
  const { wallet, version } = view.result as ExternalWalletView;

  await deps.balanceStore.setIfNewer(link.userId, wallet.balance.cents, version);
  return Output.success({ wallet });
}
