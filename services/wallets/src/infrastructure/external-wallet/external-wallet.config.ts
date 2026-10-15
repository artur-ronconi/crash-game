/**
 * External Wallet API mode (`bun run start`): the API at WALLET_API_URL holds the money.
 * Unset WALLET_API_URL → this service keeps the money in its own Postgres (`bun run dev`).
 */
export interface ExternalWalletConfig {
  apiUrl: string;
  aws: {
    region: string;
    /** LocalStack in development; unset on real AWS. */
    endpoint?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
  };
  queues: {
    /** Where WIN and LOSS are sent (the API consumes it). */
    wagerTransactions: string;
    /** Where the API publishes its outbox (this service consumes it). */
    events: string;
  };
}

export const EXTERNAL_WALLET_CONFIG = Symbol("ExternalWalletConfig");

export function externalWalletConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ExternalWalletConfig | null {
  const apiUrl = env.WALLET_API_URL?.trim();
  if (!apiUrl) return null;

  return {
    apiUrl: apiUrl.replace(/\/+$/, ""),
    aws: {
      region: env.WALLET_API_AWS_REGION?.trim() || "us-east-1",
      endpoint: env.WALLET_API_AWS_ENDPOINT_URL?.trim() || undefined,
      accessKeyId: env.WALLET_API_AWS_ACCESS_KEY_ID?.trim() || undefined,
      secretAccessKey: env.WALLET_API_AWS_SECRET_ACCESS_KEY?.trim() || undefined,
    },
    queues: {
      wagerTransactions: env.WALLET_API_WAGER_QUEUE?.trim() || "wager-transactions.fifo",
      events: env.WALLET_API_EVENTS_QUEUE?.trim() || "wagering-events.fifo",
    },
  };
}
