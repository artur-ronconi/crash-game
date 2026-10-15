import { GetQueueUrlCommand, SQSClient } from "@aws-sdk/client-sqs";

import type { ExternalWalletConfig } from "./external-wallet.config";

export const WALLET_API_SQS = Symbol("WalletApiSqs");

export function createSqsClient(config: ExternalWalletConfig): SQSClient {
  const { region, endpoint, accessKeyId, secretAccessKey } = config.aws;
  return new SQSClient({
    region,
    endpoint,
    credentials:
      accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
  });
}

/** Queue name → URL, resolved once per queue. */
export class QueueUrls {
  private readonly urls = new Map<string, Promise<string>>();

  constructor(private readonly sqs: SQSClient) {}

  resolve(name: string): Promise<string> {
    let url = this.urls.get(name);
    if (!url) {
      url = this.sqs
        .send(new GetQueueUrlCommand({ QueueName: name }))
        .then(({ QueueUrl }) => {
          if (!QueueUrl) throw new Error(`Queue not found: ${name}`);
          return QueueUrl;
        });
      url.catch(() => this.urls.delete(name));
      this.urls.set(name, url);
    }
    return url;
  }
}
