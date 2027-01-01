import { describe, expect, it } from 'vitest';
import { reviewQueueBatchAckWindow } from '../src/queue-batch-ack-window.js';

const queue = {
  scope: 'billing',
  name: 'invoices',
  revision: 'queue@head03',
  location: { file: 'queues.yaml', line: 10 },
};

const consumer = {
  scope: 'billing',
  name: 'invoice-worker',
  revision: 'queue@head03',
  location: { file: 'consumers.yaml', line: 22 },
};

const message = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  remainingVisibilityWindow: { value: 10, unit: 'seconds' },
  processingBound: { kind: 'known', value: 2, unit: 'seconds' },
  ...overrides,
});

const review = (overrides: Record<string, unknown> = {}) =>
  reviewQueueBatchAckWindow({
    queue,
    consumer,
    messages: [message('m1')],
    ...overrides,
  });

describe('offline queue batch acknowledgement window', () => {
  it('flags an early short lease that fits individually but risks expiry before batch ack', () => {
    const result = review({
      messages: [
        message('early-short', {
          remainingVisibilityWindow: { value: 4, unit: 'seconds' },
          processingBound: { kind: 'known', value: 3, unit: 'seconds' },
        }),
        message('later-long', {
          remainingVisibilityWindow: { value: 10, unit: 'seconds' },
          processingBound: { kind: 'known', value: 5, unit: 'seconds' },
        }),
      ],
    });

    expect(result.observations).toMatchObject([
      {
        code: 'risks-expiry-before-batch-ack',
        queue: { scope: 'billing', name: 'invoices' },
        consumer: 'invoice-worker',
        revision: 'queue@head03',
        evidenceLevel: 'model_inferred',
        messageId: 'early-short',
        position: 1,
        remainingVisibilityMilliseconds: '4000',
        processingBoundMilliseconds: '3000',
        completionOffsetMilliseconds: '3000',
        batchAckOffsetMilliseconds: '8000',
        perMessageOverrunMilliseconds: '0',
        batchAckOverrunMilliseconds: '4000',
      },
      {
        code: 'fits-end-of-batch',
        messageId: 'later-long',
        position: 2,
        remainingVisibilityMilliseconds: '10000',
        processingBoundMilliseconds: '5000',
        completionOffsetMilliseconds: '8000',
        batchAckOffsetMilliseconds: '8000',
        perMessageOverrunMilliseconds: '0',
        batchAckOverrunMilliseconds: '0',
      },
    ]);
  });

  it('compares unequal visibility windows across supported units in sequential order', () => {
    const result = review({
      messages: [
        message('m1', {
          remainingVisibilityWindow: { value: 1, unit: 'minutes' },
          processingBound: { kind: 'known', value: 500, unit: 'milliseconds' },
          location: { file: 'batch.yaml', line: 5 },
        }),
        message('m2', {
          remainingVisibilityWindow: { value: 3, unit: 'seconds' },
          processingBound: { kind: 'known', value: 2, unit: 'seconds' },
        }),
        message('m3', {
          remainingVisibilityWindow: { value: 2500, unit: 'milliseconds' },
          processingBound: { kind: 'known', value: 1, unit: 'seconds' },
        }),
      ],
    });

    expect(result.observations).toMatchObject([
      {
        code: 'fits-end-of-batch',
        messageId: 'm1',
        position: 1,
        file: 'batch.yaml',
        line: 5,
        remainingVisibilityMilliseconds: '60000',
        completionOffsetMilliseconds: '500',
        batchAckOffsetMilliseconds: '3500',
      },
      {
        code: 'risks-expiry-before-batch-ack',
        messageId: 'm2',
        position: 2,
        file: 'consumers.yaml',
        line: 22,
        remainingVisibilityMilliseconds: '3000',
        completionOffsetMilliseconds: '2500',
        batchAckOffsetMilliseconds: '3500',
        perMessageOverrunMilliseconds: '0',
        batchAckOverrunMilliseconds: '500',
      },
      {
        code: 'late-at-completion',
        messageId: 'm3',
        position: 3,
        remainingVisibilityMilliseconds: '2500',
        completionOffsetMilliseconds: '3500',
        batchAckOffsetMilliseconds: '3500',
        perMessageOverrunMilliseconds: '1000',
        batchAckOverrunMilliseconds: '1000',
      },
    ]);
  });

  it('reports an already late item even with per-message acknowledgement', () => {
    const result = review({
      messages: [
        message('already-late', {
          remainingVisibilityWindow: { value: 1, unit: 'seconds' },
          processingBound: { kind: 'known', value: 3, unit: 'seconds' },
        }),
        message('after', {
          remainingVisibilityWindow: { value: 10, unit: 'seconds' },
          processingBound: { kind: 'known', value: 2, unit: 'seconds' },
        }),
      ],
    });

    expect(result.observations[0]).toMatchObject({
      code: 'late-at-completion',
      messageId: 'already-late',
      position: 1,
      remainingVisibilityMilliseconds: '1000',
      completionOffsetMilliseconds: '3000',
      batchAckOffsetMilliseconds: '5000',
      perMessageOverrunMilliseconds: '2000',
      batchAckOverrunMilliseconds: '4000',
    });
    expect(result.observations[1]).toMatchObject({
      code: 'fits-end-of-batch',
      messageId: 'after',
      position: 2,
      completionOffsetMilliseconds: '5000',
      batchAckOffsetMilliseconds: '5000',
    });
  });

  it('treats exact equality as fitting for both completion and end-of-batch ack', () => {
    const result = review({
      messages: [
        message('exact-batch', {
          remainingVisibilityWindow: { value: 5, unit: 'seconds' },
          processingBound: { kind: 'known', value: 2, unit: 'seconds' },
        }),
        message('exact-end', {
          remainingVisibilityWindow: { value: 5, unit: 'seconds' },
          processingBound: { kind: 'known', value: 3, unit: 'seconds' },
        }),
      ],
    });

    expect(result.observations).toMatchObject([
      {
        code: 'fits-end-of-batch',
        completionOffsetMilliseconds: '2000',
        batchAckOffsetMilliseconds: '5000',
        perMessageOverrunMilliseconds: '0',
        batchAckOverrunMilliseconds: '0',
      },
      {
        code: 'fits-end-of-batch',
        completionOffsetMilliseconds: '5000',
        batchAckOffsetMilliseconds: '5000',
        perMessageOverrunMilliseconds: '0',
        batchAckOverrunMilliseconds: '0',
      },
    ]);
  });

  it('handles a single message where completion and batch ack offsets match', () => {
    const fitting = review({
      messages: [
        message('only-fit', {
          remainingVisibilityWindow: { value: 4, unit: 'seconds' },
          processingBound: { kind: 'known', value: 4, unit: 'seconds' },
        }),
      ],
    });
    expect(fitting.observations).toHaveLength(1);
    expect(fitting.observations[0]).toMatchObject({
      code: 'fits-end-of-batch',
      position: 1,
      completionOffsetMilliseconds: '4000',
      batchAckOffsetMilliseconds: '4000',
      perMessageOverrunMilliseconds: '0',
      batchAckOverrunMilliseconds: '0',
    });

    const late = review({
      messages: [
        message('only-late', {
          remainingVisibilityWindow: { value: 3, unit: 'seconds' },
          processingBound: { kind: 'known', value: 4, unit: 'seconds' },
        }),
      ],
    });
    expect(late.observations[0]).toMatchObject({
      code: 'late-at-completion',
      position: 1,
      completionOffsetMilliseconds: '4000',
      batchAckOffsetMilliseconds: '4000',
      perMessageOverrunMilliseconds: '1000',
      batchAckOverrunMilliseconds: '1000',
    });
  });

  it('propagates a missing duration to later completion offsets and batch ack offset', () => {
    const result = review({
      messages: [
        message('before-missing', {
          remainingVisibilityWindow: { value: 5, unit: 'seconds' },
          processingBound: { kind: 'known', value: 2, unit: 'seconds' },
        }),
        message('missing', {
          remainingVisibilityWindow: { value: 10, unit: 'seconds' },
          processingBound: { kind: 'missing' },
        }),
        message('after-missing', {
          remainingVisibilityWindow: { value: 10, unit: 'seconds' },
          processingBound: { kind: 'known', value: 1, unit: 'seconds' },
        }),
      ],
    });

    expect(result.observations[0]).toMatchObject({
      code: 'batch-ack-offset-unknown',
      messageId: 'before-missing',
      position: 1,
      processingBoundMilliseconds: '2000',
      completionOffsetMilliseconds: '2000',
      perMessageOverrunMilliseconds: '0',
    });
    expect(result.observations[0]).not.toHaveProperty('batchAckOffsetMilliseconds');
    expect(result.observations[0]).not.toHaveProperty('batchAckOverrunMilliseconds');

    expect(result.observations[1]).toMatchObject({
      code: 'processing-bound-missing',
      messageId: 'missing',
      position: 2,
    });
    expect(result.observations[1]).not.toHaveProperty('processingBoundMilliseconds');
    expect(result.observations[1]).not.toHaveProperty('completionOffsetMilliseconds');
    expect(result.observations[1]).not.toHaveProperty('batchAckOffsetMilliseconds');

    expect(result.observations[2]).toMatchObject({
      code: 'processing-bound-missing',
      messageId: 'after-missing',
      position: 3,
      processingBoundMilliseconds: '1000',
    });
    expect(result.observations[2]).not.toHaveProperty('completionOffsetMilliseconds');
    expect(result.observations[2]).not.toHaveProperty('batchAckOffsetMilliseconds');
  });

  it('still flags an already late item when a later message has a missing duration', () => {
    const result = review({
      messages: [
        message('late-before-missing', {
          remainingVisibilityWindow: { value: 1, unit: 'seconds' },
          processingBound: { kind: 'known', value: 2, unit: 'seconds' },
        }),
        message('missing', {
          remainingVisibilityWindow: { value: 10, unit: 'seconds' },
          processingBound: { kind: 'missing' },
        }),
      ],
    });

    expect(result.observations[0]).toMatchObject({
      code: 'late-at-completion',
      completionOffsetMilliseconds: '2000',
      perMessageOverrunMilliseconds: '1000',
    });
    expect(result.observations[0]).not.toHaveProperty('batchAckOffsetMilliseconds');
  });

  it('retains exact arithmetic for large safe integer durations', () => {
    const result = review({
      messages: [
        message('large-1', {
          remainingVisibilityWindow: { value: Number.MAX_SAFE_INTEGER, unit: 'milliseconds' },
          processingBound: {
            kind: 'known',
            value: Number.MAX_SAFE_INTEGER,
            unit: 'milliseconds',
          },
        }),
        message('large-2', {
          remainingVisibilityWindow: { value: 1, unit: 'minutes' },
          processingBound: { kind: 'known', value: 1, unit: 'minutes' },
        }),
      ],
    });

    expect(result.observations[0]).toMatchObject({
      code: 'risks-expiry-before-batch-ack',
      completionOffsetMilliseconds: '9007199254740991',
      batchAckOffsetMilliseconds: '9007199254800991',
      perMessageOverrunMilliseconds: '0',
      batchAckOverrunMilliseconds: '60000',
    });
  });

  it('returns no observations for an empty normalized batch', () => {
    expect(review({ messages: [] })).toEqual({ observations: [] });
  });

  it('rejects mismatched scopes, revisions, duplicate message ids, and unexpected fields', () => {
    expect(() => review({ consumer: { ...consumer, scope: 'other' } })).toThrow(/scope/);
    expect(() => review({ consumer: { ...consumer, revision: 'old' } })).toThrow(/revision/);
    expect(() => review({ messages: [message('dup'), message('dup')] })).toThrow(/Duplicate/);
    expect(() =>
      review({
        messages: [message('extra', { visibilityRenewal: true })],
      }),
    ).toThrow(/unexpected/);
  });

  it('enforces the batch entry limit', () => {
    const messages = Array.from({ length: 1_001 }, (_, index) => message(`m-${index}`));
    expect(() => review({ messages })).toThrow(/at most 1000/);
  });
});
