import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SQSClient } from '@aws-sdk/client-sqs';
import { decodeReference, encodeReference, QueueClient, QueueError } from '../src/index.js';

const options = {
  queueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/test',
  region: 'us-east-1',
  timeoutMs: 6000,
  maxAttempts: 2,
};
const reference = { version: 1 as const, id: 'delivery_1' };
const confirmation = {
  MessageId: 'confirmed-message',
  MD5OfMessageBody: createHash('md5').update(encodeReference(reference)).digest('hex'),
};
function actualSdkReply(reply: Record<string, unknown>, md5Disabled = false) {
  const handle = vi.fn(async () => ({
    response: {
      statusCode: 200,
      headers: { 'content-type': 'application/x-amz-json-1.0' },
      body: Buffer.from(JSON.stringify(reply)),
    },
  }));
  const sdk = new SQSClient({
    region: options.region,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: 1,
    requestHandler: { handle },
    ...(md5Disabled ? { md5: false } : {}),
  });
  return { sdk, handle, client: new QueueClient(options, sdk) };
}
function fake(send = vi.fn().mockResolvedValue(confirmation)) {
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
  it.each([undefined, ''])(
    'rejects HTTP200 missing message confirmation (MessageId=%s)',
    async (MessageId) => {
      const { sdk, client, handle } = actualSdkReply({
        MD5OfMessageBody: confirmation.MD5OfMessageBody,
        ...(MessageId === undefined ? {} : { MessageId }),
      });
      try {
        await expect(client.send(reference)).rejects.toMatchObject({
          operation: 'send',
          outcome: 'unknown',
          reason: 'transport',
        });
        expect(handle).toHaveBeenCalledOnce();
      } finally {
        sdk.destroy();
      }
    },
  );
  it.each([false, true])(
    'requires a real confirmation with SDK checksum disabled=%s',
    async (disabled) => {
      const { sdk, client, handle } = actualSdkReply(confirmation, disabled);
      try {
        await expect(client.send(reference)).resolves.toBeUndefined();
        expect(handle).toHaveBeenCalledOnce();
      } finally {
        sdk.destroy();
      }
    },
  );

  it.each([
    {},
    { MessageId: 'private-receipt' },
    { ...confirmation, MD5OfMessageBody: '0'.repeat(32) },
    {
      ...confirmation,
      MD5OfMessageBody: createHash('md5').update('private unrelated body').digest('hex'),
    },
    { ...confirmation, MessageId: ' ' },
    { ...confirmation, MessageId: 'private\nreceipt' },
    { ...confirmation, MessageId: 'x'.repeat(129) },
  ])(
    'rejects incomplete or inconsistent HTTP200 replies even with SDK MD5 validation disabled (%j)',
    async (reply) => {
      const { sdk, client, handle } = actualSdkReply(reply, true);
      try {
        const error: unknown = await client.send(reference).catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(QueueError);
        expect(error).toMatchObject({ operation: 'send', outcome: 'unknown', reason: 'transport' });
        expect(String(error)).toBe('QueueError: Queue send unknown: transport');
        expect(JSON.stringify(error)).not.toContain('private');
        expect(error).not.toHaveProperty('cause');
        expect(handle).toHaveBeenCalledOnce();
      } finally {
        sdk.destroy();
      }
    },
  );

  it('matches the confirmation checksum to the exact encoded reference rather than a prior send', async () => {
    const { sdk, client } = actualSdkReply(confirmation, true);
    try {
      await expect(client.send({ version: 1, id: 'different-reference' })).rejects.toMatchObject({
        outcome: 'unknown',
        reason: 'transport',
      });
    } finally {
      sdk.destroy();
    }
    const { sdk: bounded, client: accepted } = actualSdkReply(
      { ...confirmation, MessageId: 'x'.repeat(128) },
      true,
    );
    try {
      await expect(accepted.send(reference)).resolves.toBeUndefined();
    } finally {
      bounded.destroy();
    }
  });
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
  it('rejects invalid configuration for owned and injected clients', () => {
    const injected = { send: vi.fn(), destroy: vi.fn() } as unknown as SQSClient;
    const cases: Array<{ changes: Partial<typeof options>; injected: boolean }> = [
      { changes: { queueUrl: 'http://evil.example/123/q' }, injected: true },
      { changes: { queueUrl: options.queueUrl + '?x=1' }, injected: true },
      { changes: { queueUrl: options.queueUrl + '#fragment' }, injected: true },
      {
        changes: { queueUrl: 'https://sqs.us-east-1.amazonaws.com:8443/123456789012/q' },
        injected: false,
      },
      { changes: { queueUrl: 'https://sqs.us-east-1.amazonaws.com/abc/q' }, injected: false },
      { changes: { queueUrl: 'http://127.0.0.1:4566/123/q.fifo' }, injected: true },
      { changes: { region: 'US-EAST-1' }, injected: true },
      { changes: { maxAttempts: 0 }, injected: true },
      { changes: { maxAttempts: 6 }, injected: true },
      { changes: { timeoutMs: 99 }, injected: true },
      { changes: { timeoutMs: 120001 }, injected: true },
    ];
    for (const { changes, injected: useInjected } of cases) {
      expect(
        () => new QueueClient({ ...options, ...changes }, useInjected ? injected : undefined),
      ).toThrow('Invalid queue configuration');
    }
  });
  it('does not dispatch pre-cancelled operations', async () => {
    const { client, transport } = fake();
    const controller = new AbortController();
    controller.abort();
    await expect(client.send(reference, controller.signal)).rejects.toMatchObject({
      outcome: 'failed',
      reason: 'aborted',
    });
    expect(transport.send).not.toHaveBeenCalled();
  });
  it('rejects invalid receipts and visibility values before dispatch', async () => {
    const { client, transport } = fake();
    await expect(client.delete('')).rejects.toThrow('Invalid receipt');
    for (const seconds of [-1, 43201, 0.5])
      await expect(client.changeVisibility('r', seconds)).rejects.toThrow(
        'Invalid visibility options',
      );
    await expect(client.changeVisibility('', 1)).rejects.toThrow('Invalid visibility options');
    expect(transport.send).not.toHaveBeenCalled();
  });
  it('classifies modeled service names without exposing unknown names or messages', async () => {
    for (const name of [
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
    ]) {
      const { client } = fake(
        vi
          .fn()
          .mockRejectedValue(
            Object.assign(new Error('secret body'), { name, $metadata: { httpStatusCode: 400 } }),
          ),
      );
      await expect(client.send(reference)).rejects.toMatchObject({
        outcome: 'unknown',
        reason: 'service',
        serviceName: name,
        status: 400,
      });
    }
    const { client } = fake(
      vi.fn().mockRejectedValue(
        Object.assign(new Error('secret body'), {
          name: 'secret-name',
          $metadata: { httpStatusCode: 503 },
        }),
      ),
    );
    const error = await client.send(reference).catch((value: unknown) => value);
    expect(error).toMatchObject({
      outcome: 'unknown',
      reason: 'service',
      serviceName: undefined,
      status: 503,
    });
    expect(JSON.stringify(error)).not.toContain('secret');
  });
});
import { createHash } from 'node:crypto';
