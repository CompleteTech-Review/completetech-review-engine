import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';

export type Reference = { version: 1; id: string };
export type Delivery = { reference: Reference; receipt: string };
export type QueueOptions = {
  queueUrl: string;
  region: string;
  timeoutMs: number;
  maxAttempts: number;
};

export class QueueError extends Error {
  constructor(
    readonly operation: string,
    readonly outcome: 'unknown' | 'failed',
  ) {
    super(`Queue ${operation} ${outcome}`);
    this.name = 'QueueError';
  }
}

export function encodeReference(reference: Reference): string {
  if (reference.version !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(reference.id)) {
    throw new Error('Invalid queue reference');
  }
  return JSON.stringify({ version: 1, id: reference.id });
}

export function decodeReference(body: string): Reference {
  try {
    if (body.length > 160) throw new Error();
    const value: unknown = JSON.parse(body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length !== 2 || record.version !== 1 || typeof record.id !== 'string')
      throw new Error();
    const result: Reference = { version: 1, id: record.id };
    encodeReference(result);
    return result;
  } catch {
    throw new Error('Invalid queue reference');
  }
}

function integer(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export class QueueClient {
  private readonly client: SQSClient;
  private readonly options: QueueOptions;
  constructor(options: QueueOptions, client?: SQSClient) {
    let url: URL;
    try {
      url = new URL(options.queueUrl);
    } catch {
      throw new Error('Invalid queue configuration');
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !options.region.trim() ||
      !integer(options.timeoutMs, 100, 120000) ||
      !integer(options.maxAttempts, 1, 5)
    )
      throw new Error('Invalid queue configuration');
    this.options = { ...options };
    this.client =
      client ?? new SQSClient({ region: options.region, maxAttempts: options.maxAttempts });
  }

  private async call<T>(
    operation: string,
    signal: AbortSignal | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      return await fn(combined);
    } catch {
      throw new QueueError(operation, operation === 'send' ? 'unknown' : 'failed');
    }
  }

  async send(reference: Reference, signal?: AbortSignal): Promise<void> {
    const body = encodeReference(reference);
    await this.call('send', signal, async (abortSignal) => {
      await this.client.send(
        new SendMessageCommand({ QueueUrl: this.options.queueUrl, MessageBody: body }),
        { abortSignal },
      );
    });
  }

  async receive(
    options: { maxMessages: number; waitSeconds: number; visibilitySeconds: number },
    signal?: AbortSignal,
  ): Promise<Delivery[]> {
    if (
      !integer(options.maxMessages, 1, 10) ||
      !integer(options.waitSeconds, 0, 20) ||
      !integer(options.visibilitySeconds, 0, 43200) ||
      this.options.timeoutMs <= options.waitSeconds * 1000
    )
      throw new Error('Invalid receive options');
    const result = await this.call('receive', signal, (abortSignal) =>
      this.client.send(
        new ReceiveMessageCommand({
          QueueUrl: this.options.queueUrl,
          MaxNumberOfMessages: options.maxMessages,
          WaitTimeSeconds: options.waitSeconds,
          VisibilityTimeout: options.visibilitySeconds,
        }),
        { abortSignal },
      ),
    );
    return (result.Messages ?? []).map((message) => {
      if (!message.Body || !message.ReceiptHandle) throw new QueueError('receive', 'failed');
      try {
        return { reference: decodeReference(message.Body), receipt: message.ReceiptHandle };
      } catch {
        throw new QueueError('receive', 'failed');
      }
    });
  }

  async delete(receipt: string, signal?: AbortSignal): Promise<void> {
    if (!receipt) throw new Error('Invalid receipt');
    await this.call('delete', signal, async (abortSignal) => {
      await this.client.send(
        new DeleteMessageCommand({ QueueUrl: this.options.queueUrl, ReceiptHandle: receipt }),
        { abortSignal },
      );
    });
  }

  async changeVisibility(receipt: string, seconds: number, signal?: AbortSignal): Promise<void> {
    if (!receipt || !integer(seconds, 0, 43200)) throw new Error('Invalid visibility options');
    await this.call('visibility', signal, async (abortSignal) => {
      await this.client.send(
        new ChangeMessageVisibilityCommand({
          QueueUrl: this.options.queueUrl,
          ReceiptHandle: receipt,
          VisibilityTimeout: seconds,
        }),
        { abortSignal },
      );
    });
  }
}
