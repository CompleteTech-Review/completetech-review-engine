import { describe, expect, it, vi } from 'vitest';
import { SQSClient } from '@aws-sdk/client-sqs';
import { decodeReference, encodeReference, QueueClient } from '../src/index.js';

const options = {
  queueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/test',
  region: 'us-east-1',
  timeoutMs: 6000,
  maxAttempts: 2,
};
const reference = { version: 1 as const, id: 'delivery_1' };
function fake(send = vi.fn().mockResolvedValue({})) {
  const transport = { send, destroy: vi.fn() };
  return { transport, client: new QueueClient(options, transport as unknown as SQSClient) };
}
describe('queue references', () => {
  it('round trips and enforces exact keys, version, identifier and body bounds', () => {
    expect(decodeReference(encodeReference(reference))).toEqual(reference);
    expect(encodeReference({ version: 1, id: 'x'.repeat(128) })).toBeTruthy();
    expect(() => encodeReference({ version: 1, id: 'x'.repeat(129) })).toThrow();
    for (const value of [
      '{}',
      '{',
      '{"version":2,"id":"a"}',
      '{"version":1,"id":"a","extra":1}',
      JSON.stringify({ version: 1, id: 'x'.repeat(129) }),
      JSON.stringify({ version: 1, id: 'a' }) + ' '.repeat(161),
    ])
      expect(() => decodeReference(value)).toThrow();
  });
});
describe('transport', () => {
  it('preserves valid deliveries and only receipts of rejected bodies in a mixed batch', async () => {
    const { client } = fake(
      vi.fn().mockResolvedValue({
        Messages: [
          { Body: encodeReference(reference), ReceiptHandle: 'good' },
          { Body: 'secret', ReceiptHandle: 'bad' },
          { ReceiptHandle: 'missing-body' },
          { Body: '{"version":2,"id":"future"}', ReceiptHandle: 'future' },
          { Body: encodeReference(reference) },
          { Body: '{"foreign":true}', ReceiptHandle: 'foreign' },
        ],
      }),
    );
    const result = await client.receive({ maxMessages: 10, waitSeconds: 0, visibilitySeconds: 1 });
    expect(result).toEqual({
      deliveries: [{ reference, receipt: 'good' }],
      rejected: [
        { receipt: 'bad' },
        { receipt: 'missing-body' },
        { receipt: 'future' },
        {},
        { receipt: 'foreign' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('maps latest receipts and visibility without changing arguments', async () => {
    const { client, transport } = fake();
    await client.delete('latest');
    await client.changeVisibility('other', 42);
    expect(transport.send.mock.calls[0]?.[0].input).toMatchObject({
      ReceiptHandle: 'latest',
      QueueUrl: options.queueUrl,
    });
    expect(transport.send.mock.calls[1]?.[0].input).toMatchObject({
      ReceiptHandle: 'other',
      VisibilityTimeout: 42,
    });
    expect(() => client.close()).not.toThrow();
    expect(transport.destroy).not.toHaveBeenCalled();
  });
  it('bounds polls and rejects malformed and unsafe owned URLs', async () => {
    const { client } = fake();
    await expect(
      client.receive({ maxMessages: 11, waitSeconds: 0, visibilitySeconds: 1 }),
    ).rejects.toThrow();
    await expect(
      client.receive({ maxMessages: 1, waitSeconds: 2, visibilitySeconds: 1 }),
    ).rejects.toThrow();
    for (const queueUrl of [
      'http://sqs.us-east-1.amazonaws.com/123456789012/q',
      'https://evil.invalid/123456789012/q',
      'https://user@sqs.us-east-1.amazonaws.com/123456789012/q',
      'https://sqs.us-west-2.amazonaws.com/123456789012/q',
      'https://sqs.us-east-1.amazonaws.com/',
      'https://sqs.us-east-1.amazonaws.com/123456789012/q.fifo',
    ])
      expect(() => new QueueClient({ ...options, queueUrl })).toThrow(
        'Invalid queue configuration',
      );
    expect(() => new QueueClient({ ...options, region: undefined as unknown as string })).toThrow(
      'Invalid queue configuration',
    );
    const owned = new QueueClient(options);
    owned.close();
  });
  it('pins the owned SDK endpoint policy and destroys only the owned client', async () => {
    const spy = vi.spyOn(SQSClient.prototype, 'destroy');
    const client = new QueueClient(options);
    const sdk = (client as unknown as { client: SQSClient }).client;
    expect(sdk.config.useQueueUrlAsEndpoint).toBe(false);
    expect((await sdk.config.endpoint!()).hostname).toBe('sqs.us-east-1.amazonaws.com');
    client.close();
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
  it('reports timeout and abort as unknown after dispatch on every operation', async () => {
    for (const operation of ['send', 'receive', 'delete', 'visibility'] as const) {
      const send = vi.fn(
        (_command, opts: { abortSignal: AbortSignal }) =>
          new Promise((_resolve, reject) =>
            opts.abortSignal.addEventListener('abort', () => reject(new Error('sensitive')), {
              once: true,
            }),
          ),
      );
      const client = new QueueClient({ ...options, timeoutMs: 100 }, {
        send,
      } as unknown as SQSClient);
      const call = (signal?: AbortSignal) =>
        operation === 'send'
          ? client.send(reference, signal)
          : operation === 'receive'
            ? client.receive({ maxMessages: 1, waitSeconds: 0, visibilitySeconds: 1 }, signal)
            : operation === 'delete'
              ? client.delete('r', signal)
              : client.changeVisibility('r', 1, signal);
      await expect(call()).rejects.toMatchObject({ outcome: 'unknown', reason: 'timeout' });
      const controller = new AbortController();
      const pending = call(controller.signal);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ outcome: 'unknown', reason: 'aborted' });
    }
  });
  it('redacts transport and service errors without asserting a definite outcome', async () => {
    const { client } = fake(
      vi.fn().mockRejectedValue(
        Object.assign(new Error('secret'), {
          name: 'AccessDenied',
          $metadata: { httpStatusCode: 403 },
        }),
      ),
    );
    const error = await client.send(reference).catch((value: unknown) => value);
    expect(error).toMatchObject({
      outcome: 'unknown',
      reason: 'service',
      serviceName: 'AccessDenied',
      status: 403,
    });
    expect(JSON.stringify(error)).not.toContain('secret');
  });
});
