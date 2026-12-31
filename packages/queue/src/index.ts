export { selectFairDispatch } from './fair-dispatch.js';
export type { FairDispatchJob, FairDispatchCapacity, FairDispatchResult } from './fair-dispatch.js';
export { planFairDispatchBatch, MAX_FAIR_DISPATCH_BATCH_SIZE } from './dispatch-batch.js';
export type { FairDispatchBatchOptions, FairDispatchBatchResult } from './dispatch-batch.js';

export { workflowHandoffInput, workflowHandoffDigest } from './workflow-handoff.js';
export type {
  WorkflowAdmissionReceipt,
  WorkflowTopology,
  WorkflowHandoff,
  WorkflowHandoffInput,
} from './workflow-handoff.js';

import { createHash } from 'node:crypto';
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { QueueError, type Reference } from './protocol.js';

export { QueueError } from './protocol.js';
export type { Reference } from './protocol.js';

export { OutboxDispatcher } from './outbox-dispatcher.js';
export type {
  OutboxLease,
  OutboxStore,
  OutboxDispatcherOptions,
  OutboxDispatchResult,
  OutboxDispatchEvent,
} from './outbox-dispatcher.js';

export type Delivery = { reference: Reference; receipt: string };
export type ReceiveResult = { deliveries: Delivery[]; rejected: { receipt?: string }[] };
export type QueueOptions = {
  queueUrl: string;
  region: string;
  timeoutMs: number;
  maxAttempts: number;
};

export function encodeReference(reference: Reference): string {
  if (!reference || typeof reference !== 'object' || Array.isArray(reference)) {
    throw new Error('Invalid queue reference');
  }
  const { version, id } = reference;
  if (version !== 1 || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new Error('Invalid queue reference');
  }
  return JSON.stringify({ version, id });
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
  private readonly owned: boolean;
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
      (url.protocol === 'http:' &&
        (!client || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) ||
      url.search ||
      url.hash ||
      typeof options.region !== 'string' ||
      !/^[a-z]{2}(?:-gov)?-[a-z]+-\d$/.test(options.region) ||
      !url.pathname ||
      url.pathname === '/' ||
      url.pathname.endsWith('/') ||
      url.pathname.toLowerCase().endsWith('.fifo') ||
      (!client &&
        (url.protocol !== 'https:' ||
          url.hostname !== `sqs.${options.region}.amazonaws.com` ||
          !/^\/\d{12}\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname) ||
          !!url.port)) ||
      !integer(options.timeoutMs, 100, 120000) ||
      !integer(options.maxAttempts, 1, 5)
    )
      throw new Error('Invalid queue configuration');
    this.options = { ...options };
    this.owned = !client;
    this.client =
      client ??
      new SQSClient({
        region: options.region,
        endpoint: `https://sqs.${options.region}.amazonaws.com`,
        maxAttempts: options.maxAttempts,
        useQueueUrlAsEndpoint: false,
      });
  }

  private async call<T>(
    operation: string,
    signal: AbortSignal | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) throw new QueueError(operation, 'failed', 'aborted');
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      return await fn(combined);
    } catch (error: unknown) {
      const reason = signal?.aborted ? 'aborted' : timeout.aborted ? 'timeout' : 'transport';
      const candidate =
        error && typeof error === 'object'
          ? (error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } })
          : undefined;
      const status = candidate?.$metadata?.httpStatusCode;
      const knownNames = [
        'AccessDenied',
        'AccessDeniedException',
        'QueueDoesNotExist',
        'InvalidAddress',
        'ReceiptHandleIsInvalid',
        'InvalidParameterValue',
        'RequestThrottled',
        'ThrottlingException',
        'KmsThrottled',
        'KmsAccessDenied',
        'KmsDisabled',
        'KmsNotFound',
        'KmsInvalidState',
        'KmsInvalidKeyUsage',
        'KmsOptInRequired',
        'MessageNotInflight',
        'OverLimit',
        'InvalidSecurity',
        'UnsupportedOperation',
        'InvalidMessageContents',
      ];
      const name =
        typeof candidate?.name === 'string' && knownNames.includes(candidate.name)
          ? candidate.name
          : undefined;
      if (
        reason === 'transport' &&
        typeof status === 'number' &&
        Number.isInteger(status) &&
        status >= 400 &&
        status <= 599
      ) {
        throw new QueueError(operation, 'unknown', 'service', name, status);
      }
      throw new QueueError(operation, 'unknown', reason);
    }
  }

  close(): void {
    if (this.owned) this.client.destroy();
  }

  async send(reference: Reference, signal?: AbortSignal): Promise<void> {
    const body = encodeReference(reference);
    await this.call('send', signal, async (abortSignal) => {
      const confirmation = await this.client.send(
        new SendMessageCommand({ QueueUrl: this.options.queueUrl, MessageBody: body }),
        { abortSignal },
      );
      // Do not equate a resolved SDK promise with a complete service acknowledgement.
      // The SDK's checksum middleware is configurable and does not require MessageId.
      if (
        typeof confirmation?.MessageId !== 'string' ||
        !/^[\x21-\x7e]{1,128}$/.test(confirmation.MessageId) ||
        confirmation.MD5OfMessageBody !== createHash('md5').update(body).digest('hex')
      )
        throw new Error('Invalid queue confirmation');
    });
  }

  async receive(
    options: { maxMessages: number; waitSeconds: number; visibilitySeconds: number },
    signal?: AbortSignal,
  ): Promise<ReceiveResult> {
    if (
      !integer(options.maxMessages, 1, 10) ||
      !integer(options.waitSeconds, 0, 20) ||
      !integer(options.visibilitySeconds, 0, 43200) ||
      (options.waitSeconds > 0 && this.options.timeoutMs < options.waitSeconds * 1000 + 5000)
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
    const output: ReceiveResult = { deliveries: [], rejected: [] };
    for (const message of result.Messages ?? []) {
      const receipt = message.ReceiptHandle;
      if (!receipt || !message.Body) {
        output.rejected.push(receipt ? { receipt } : {});
        continue;
      }
      try {
        output.deliveries.push({ reference: decodeReference(message.Body), receipt });
      } catch {
        output.rejected.push({ receipt });
      }
    }
    return output;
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

/** Explicit synthetic loopback transport. Never used as a production fallback. */
export function createLocalQueue(options: QueueOptions & { endpoint: string }): {
  queue: QueueClient;
  close(): void;
} {
  let endpoint: URL;
  let queueUrl: URL;
  try {
    endpoint = new URL(options.endpoint);
    queueUrl = new URL(options.queueUrl);
    if (
      endpoint.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.pathname !== '/' ||
      queueUrl.origin !== endpoint.origin
    )
      throw new Error();
  } catch {
    throw new Error('Invalid local queue configuration');
  }
  const transport = new SQSClient({
    region: options.region,
    endpoint: endpoint.origin,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: options.maxAttempts,
    useQueueUrlAsEndpoint: false,
  });
  try {
    const queue = new QueueClient(options, transport);
    return { queue, close: () => transport.destroy() };
  } catch {
    transport.destroy();
    throw new Error('Invalid local queue configuration');
  }
}
