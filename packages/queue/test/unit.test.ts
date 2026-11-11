import { describe, expect, it, vi } from 'vitest';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { decodeReference, encodeReference, QueueClient, QueueError } from '../src/index.js';

const options = {
  queueUrl: 'https://example.invalid/queue',
  region: 'test',
  timeoutMs: 1000,
  maxAttempts: 2,
};
describe('queue reference and transport', () => {
  it('round trips a bounded reference and rejects malformed data', () => {
    expect(decodeReference(encodeReference({ version: 1, id: 'abc_123' }))).toEqual({
      version: 1,
      id: 'abc_123',
    });
    for (const value of ['{}', '{', '{"version":1,"id":"a","secret":"x"}', 'x'.repeat(161)])
      expect(() => decodeReference(value)).toThrow('Invalid queue reference');
  });
  it('only reports success after transport resolves, and hides underlying failures', async () => {
    const send = vi.fn().mockRejectedValue(new Error('secret payload'));
    const client = new QueueClient(options, { send } as unknown as SQSClient);
    await expect(client.send({ version: 1, id: 'a' })).rejects.toEqual(
      new QueueError('send', 'unknown'),
    );
    expect(send).toHaveBeenCalledOnce();
  });
  it('passes cancellation to transport and validates bounds', async () => {
    const send = vi.fn().mockResolvedValue({});
    const client = new QueueClient(options, { send } as unknown as SQSClient);
    const controller = new AbortController();
    controller.abort();
    await client.send({ version: 1, id: 'a' }, controller.signal);
    expect(send.mock.calls[0]?.[1].abortSignal.aborted).toBe(true);
    await expect(
      client.receive({ maxMessages: 11, waitSeconds: 0, visibilitySeconds: 1 }),
    ).rejects.toThrow();
    expect(() => new QueueClient({ ...options, maxAttempts: 0 })).toThrow();
  });
});
