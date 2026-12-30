import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { decodeReference, encodeReference, QueueClient, type Reference } from '../src/index.js';

const options = {
  queueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/test',
  region: 'us-east-1',
  timeoutMs: 6000,
  maxAttempts: 2,
};

function makeConfirmingTransport() {
  const sentBodies: string[] = [];
  const send = vi.fn(async (command: { input: { MessageBody?: string } }) => {
    const body = command.input.MessageBody;
    if (typeof body !== 'string') {
      throw new Error('Unexpected non-string MessageBody');
    }
    sentBodies.push(body);
    return {
      MessageId: `msg-${sentBodies.length}`,
      MD5OfMessageBody: createHash('md5').update(body).digest('hex'),
    };
  });
  const transport = { send, destroy: vi.fn() };
  return {
    sentBodies,
    send,
    transport,
    client: new QueueClient(options, transport as unknown as SQSClient),
  };
}

function makeReceiveTransport(messages: Array<{ Body?: string; ReceiptHandle?: string }>) {
  const send = vi.fn(async () => ({ Messages: messages }));
  const transport = { send, destroy: vi.fn() };
  return {
    send,
    client: new QueueClient(options, transport as unknown as SQSClient),
  };
}

describe('queue reference send/receive parity', () => {
  it('captures version and id accessors once and serializes the validated values', async () => {
    const { sentBodies, send, client } = makeConfirmingTransport();
    let versionReads = 0;
    let idReads = 0;

    const changing = {
      get version() {
        versionReads += 1;
        return versionReads === 1 ? 1 : 2;
      },
      get id() {
        idReads += 1;
        return idReads === 1 ? 'valid_id-1' : 'invalid!';
      },
    } as unknown as Reference;

    await expect(client.send(changing)).resolves.toBeUndefined();
    expect(versionReads).toBe(1);
    expect(idReads).toBe(1);
    expect(send).toHaveBeenCalledOnce();
    expect(sentBodies).toEqual(['{"version":1,"id":"valid_id-1"}']);
    const [firstBody] = sentBodies;
    expect(firstBody).toBeDefined();
    expect(decodeReference(firstBody as string)).toEqual({ version: 1, id: 'valid_id-1' });
  });

  it('rejects a changing accessor whose first read is invalid before calling transport', async () => {
    const { send, client } = makeConfirmingTransport();
    let idReads = 0;

    const invalidFirst = {
      version: 1,
      get id() {
        idReads += 1;
        return idReads === 1 ? 'bad id!' : 'valid_id';
      },
    } as unknown as Reference;

    await expect(client.send(invalidFirst)).rejects.toThrow('Invalid queue reference');
    expect(idReads).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['missing id property', { version: 1 }],
    ['undefined id', { version: 1, id: undefined }],
    ['null id', { version: 1, id: null }],
    ['numeric id', { version: 1, id: 12345 }],
    ['array id', { version: 1, id: ['valid_id'] }],
    ['boolean id', { version: 1, id: true }],
    ['object with toString', { version: 1, id: { toString: () => 'valid_id' } }],
    ['boxed String id', { version: 1, id: new String('valid_id') }],
    ['boxed Number version', { version: new Number(1), id: 'valid_id' }],
    ['string version', { version: '1', id: 'valid_id' }],
    ['boolean version', { version: true, id: 'valid_id' }],
    ['wrong numeric version', { version: 2, id: 'valid_id' }],
    ['empty id', { version: 1, id: '' }],
    ['over-length id (129 chars)', { version: 1, id: 'a'.repeat(129) }],
    ['invalid punctuation id', { version: 1, id: 'delivery.1' }],
    ['whitespace id', { version: 1, id: 'delivery 1' }],
    ['null reference', null],
    ['undefined reference', undefined],
    ['array reference', [1, 'valid_id']],
    ['string reference', '{"version":1,"id":"valid_id"}'],
  ])('rejects %s before reaching the transport', async (_label, candidate) => {
    const { send, client } = makeConfirmingTransport();
    await expect(client.send(candidate as unknown as Reference)).rejects.toThrow(
      'Invalid queue reference',
    );
    expect(send).not.toHaveBeenCalled();
    expect(() => encodeReference(candidate as unknown as Reference)).toThrow(
      'Invalid queue reference',
    );
  });

  it('strips ordinary extra fields while preserving the opaque format', async () => {
    const { sentBodies, send, client } = makeConfirmingTransport();
    const withExtra = {
      version: 1 as const,
      id: 'delivery_42',
      extra: 'should-not-be-serialized',
      nested: { secret: 'hidden' },
    } as Reference;

    await expect(client.send(withExtra)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
    expect(sentBodies).toEqual(['{"version":1,"id":"delivery_42"}']);
    expect(sentBodies[0]).not.toContain('extra');
    expect(sentBodies[0]).not.toContain('hidden');
  });

  it('accepts boundary lengths (1 and 128) and round-trips through receive alongside malformed siblings', async () => {
    const { sentBodies, send, client: sender } = makeConfirmingTransport();
    const minRef: Reference = { version: 1, id: 'a' };
    const maxRef: Reference = { version: 1, id: 'Z'.repeat(128) };

    await expect(sender.send(minRef)).resolves.toBeUndefined();
    await expect(sender.send(maxRef)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
    const [minBody, maxBody] = sentBodies;
    if (minBody === undefined || maxBody === undefined) {
      throw new Error('Expected two sent message bodies');
    }
    expect(minBody).toBe('{"version":1,"id":"a"}');
    expect(maxBody).toBe(`{"version":1,"id":"${'Z'.repeat(128)}"}`);
    expect(maxBody.length).toBeLessThanOrEqual(160);

    const { client: receiver } = makeReceiveTransport([
      { Body: minBody, ReceiptHandle: 'receipt-min' },
      { Body: '{"version":1}', ReceiptHandle: 'receipt-missing-id' },
      { Body: '{"version":1,"id":123}', ReceiptHandle: 'receipt-number-id' },
      { Body: '{"version":1,"id":["abc"]}', ReceiptHandle: 'receipt-array-id' },
      { Body: '{"version":1,"id":"a","extra":1}', ReceiptHandle: 'receipt-extra' },
      { Body: maxBody, ReceiptHandle: 'receipt-max' },
      { Body: minBody },
      { ReceiptHandle: 'receipt-no-body' },
    ]);

    const result = await receiver.receive({
      maxMessages: 10,
      waitSeconds: 0,
      visibilitySeconds: 30,
    });

    expect(result.deliveries).toEqual([
      { reference: minRef, receipt: 'receipt-min' },
      { reference: maxRef, receipt: 'receipt-max' },
    ]);
    expect(result.rejected).toEqual([
      { receipt: 'receipt-missing-id' },
      { receipt: 'receipt-number-id' },
      { receipt: 'receipt-array-id' },
      { receipt: 'receipt-extra' },
      {},
      { receipt: 'receipt-no-body' },
    ]);
  });
});
