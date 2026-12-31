import { describe, expect, it } from 'vitest';
import {
  QUEUE_BATCH_RETENTION_FIT_MAX_ENTRIES,
  reviewQueueBatchRetentionFit,
} from '../src/queue-batch-retention-fit.js';

const queue = {
  scope: 'billing',
  name: 'invoices',
  revision: 'queue@head02',
  location: { file: 'queues.yaml', line: 12 },
  retention: { value: 10, unit: 'seconds' },
  oldestMessageAgeAtOpen: { kind: 'known', value: 2, unit: 'seconds' },
  maxRemainingLinger: { value: 3, unit: 'seconds' },
};

const consumer = (name: string, overrides: Record<string, unknown> = {}) => ({
  scope: 'billing',
  name,
  revision: 'queue@head02',
  location: { file: 'consumers.yaml', line: 20 },
  processingBound: { kind: 'known', value: 4, unit: 'seconds' },
  ...overrides,
});

const review = (overrides: Record<string, unknown> = {}) =>
  reviewQueueBatchRetentionFit({
    queue,
    consumers: [consumer('invoice-worker')],
    ...overrides,
  });

describe('offline queue batch retention fit', () => {
  it('treats exact expiry as within retention with zero slack', () => {
    const result = review({
      consumers: [
        consumer('exact', { processingBound: { kind: 'known', value: 5, unit: 'seconds' } }),
      ],
    });
    expect(result).toMatchObject({
      evidenceLevel: 'model_inferred',
      observations: [
        {
          code: 'within-retention',
          queue: { scope: 'billing', name: 'invoices' },
          consumer: 'exact',
          revision: 'queue@head02',
          file: 'consumers.yaml',
          line: 20,
          evidenceLevel: 'model_inferred',
          retentionMilliseconds: '10000',
          oldestMessageAgeAtOpenMilliseconds: '2000',
          remainingRetentionMilliseconds: '8000',
          maxRemainingLingerMilliseconds: '3000',
          processingBoundMilliseconds: '5000',
          completionAgeMilliseconds: '10000',
          slackMilliseconds: '0',
          overrunMilliseconds: '0',
        },
      ],
    });
    expect(result.firstExhaustedWindow).toBeUndefined();
  });

  it('reports one unit of slack when completion finishes 1 ms before retention', () => {
    const result = review({
      consumers: [
        consumer('one-ms-slack', {
          processingBound: { kind: 'known', value: 4_999, unit: 'milliseconds' },
        }),
      ],
    });
    expect(result.observations[0]).toMatchObject({
      code: 'within-retention',
      completionAgeMilliseconds: '9999',
      slackMilliseconds: '1',
      overrunMilliseconds: '0',
    });
    expect(result.firstExhaustedWindow).toBeUndefined();
  });

  it('reports possible expiry when linger is zero and processing exhausts retention', () => {
    const result = review({
      queue: { ...queue, maxRemainingLinger: { value: 0, unit: 'milliseconds' } },
      consumers: [
        consumer('slow-worker', {
          processingBound: { kind: 'known', value: 8_001, unit: 'milliseconds' },
        }),
      ],
    });
    expect(result.observations[0]).toMatchObject({
      code: 'possible-expiry',
      maxRemainingLingerMilliseconds: '0',
      completionAgeMilliseconds: '10001',
      slackMilliseconds: '0',
      overrunMilliseconds: '1',
      exhaustionStage: 'processing',
      evidenceLevel: 'model_inferred',
    });
    expect(result.firstExhaustedWindow).toMatchObject({
      queue: { scope: 'billing', name: 'invoices' },
      consumer: 'slow-worker',
      revision: 'queue@head02',
      exhaustionStage: 'processing',
    });
  });

  it('identifies linger as the first newly exhausted retention window when age plus linger exceeds retention', () => {
    const result = review({
      queue: {
        ...queue,
        oldestMessageAgeAtOpen: { kind: 'known', value: 8, unit: 'seconds' },
        maxRemainingLinger: { value: 3, unit: 'seconds' },
      },
      consumers: [
        consumer('linger-bound', {
          processingBound: { kind: 'known', value: 1, unit: 'seconds' },
        }),
      ],
    });
    expect(result.observations[0]).toMatchObject({
      code: 'possible-expiry',
      exhaustionStage: 'linger',
      overrunMilliseconds: '2000',
    });
    expect(result.firstExhaustedWindow).toMatchObject({
      consumer: 'linger-bound',
      exhaustionStage: 'linger',
    });
  });

  it('compares two consumers sharing a queue and produces deterministic output under reordering', () => {
    const fast = consumer('alpha-fast', {
      processingBound: { kind: 'known', value: 4, unit: 'seconds' },
    });
    const slow = consumer('beta-slow', {
      processingBound: { kind: 'known', value: 6, unit: 'seconds' },
    });
    const forward = review({ consumers: [fast, slow] });
    const reversed = review({ consumers: [slow, fast] });
    expect(reversed).toEqual(forward);
    expect(forward.observations.map((item) => [item.consumer, item.code])).toEqual([
      ['alpha-fast', 'within-retention'],
      ['beta-slow', 'possible-expiry'],
    ]);
    expect(forward.firstExhaustedWindow).toMatchObject({
      consumer: 'beta-slow',
      exhaustionStage: 'processing',
    });
  });

  it('keeps unavailable age bounds and missing processing bounds explicit', () => {
    const unknownAge = review({
      queue: { ...queue, oldestMessageAgeAtOpen: { kind: 'unknown' } },
      consumers: [consumer('worker')],
    });
    expect(unknownAge.observations[0]).toMatchObject({
      code: 'age-unknown',
      evidenceLevel: 'model_inferred',
    });
    expect(unknownAge.observations[0]?.oldestMessageAgeAtOpenMilliseconds).toBeUndefined();
    expect(unknownAge.firstExhaustedWindow).toBeUndefined();

    const missingBound = review({
      consumers: [consumer('worker', { processingBound: { kind: 'missing' } })],
    });
    expect(missingBound.observations[0]).toMatchObject({
      code: 'processing-bound-missing',
      remainingRetentionMilliseconds: '8000',
    });
    expect(missingBound.firstExhaustedWindow).toBeUndefined();
  });

  it('distinguishes messages already expired at batch opening without claiming loss', () => {
    const result = review({
      queue: {
        ...queue,
        oldestMessageAgeAtOpen: { kind: 'known', value: 10_001, unit: 'milliseconds' },
      },
    });
    expect(result.observations[0]).toMatchObject({
      code: 'already-expired',
      remainingRetentionMilliseconds: '0',
      evidenceLevel: 'model_inferred',
    });
    expect(result.firstExhaustedWindow).toBeUndefined();
  });

  it('uses exact bigint arithmetic for large durations and rejects unsafe integer inputs', () => {
    const large = review({
      queue: {
        ...queue,
        retention: { value: Number.MAX_SAFE_INTEGER, unit: 'milliseconds' },
        oldestMessageAgeAtOpen: {
          kind: 'known',
          value: Number.MAX_SAFE_INTEGER,
          unit: 'milliseconds',
        },
        maxRemainingLinger: { value: 1, unit: 'minutes' },
      },
      consumers: [
        consumer('large-exact', {
          processingBound: { kind: 'known', value: 2, unit: 'seconds' },
        }),
      ],
    });
    expect(large.observations[0]).toMatchObject({
      code: 'possible-expiry',
      exhaustionStage: 'linger',
      completionAgeMilliseconds: '9007199254802991',
      overrunMilliseconds: '62000',
    });

    expect(() =>
      review({
        queue: {
          ...queue,
          retention: { value: Number.MAX_SAFE_INTEGER + 1, unit: 'milliseconds' },
        },
      }),
    ).toThrow(/safe integer/);
    expect(() =>
      review({
        consumers: [
          consumer('neg', { processingBound: { kind: 'known', value: -1, unit: 'seconds' } }),
        ],
      }),
    ).toThrow(/safe integer/);
    expect(() =>
      review({
        queue: { ...queue, maxRemainingLinger: { value: 1.5, unit: 'seconds' } },
      }),
    ).toThrow(/safe integer/);
  });

  it('rejects malformed, incomplete, unmatched, duplicate, and oversized inputs', () => {
    expect(() => reviewQueueBatchRetentionFit(null)).toThrow(/object/);
    expect(() => reviewQueueBatchRetentionFit({ queue })).toThrow(/missing or unexpected/);
    expect(() =>
      review({ queue: { ...queue, retention: { value: 1, unit: 'toString' } } }),
    ).toThrow(/unsupported/);
    expect(() => review({ consumers: [consumer('bad-scope', { scope: 'other' })] })).toThrow(
      /scope/,
    );
    expect(() => review({ consumers: [consumer('bad-rev', { revision: 'old' })] })).toThrow(
      /revision/,
    );
    expect(() => review({ consumers: [consumer('dup'), consumer('dup')] })).toThrow(/Duplicate/);
    expect(() =>
      review({
        consumers: Array.from({ length: QUEUE_BATCH_RETENTION_FIT_MAX_ENTRIES + 1 }, (_, i) =>
          consumer(`c-${i}`),
        ),
      }),
    ).toThrow(/at most/);
    expect(() =>
      review({ queue: { ...queue, location: { file: 'queues.yaml', line: 0 } } }),
    ).toThrow(/positive/);
    expect(() => review({ queue: { ...queue, oldestMessageAgeAtOpen: { kind: 'bad' } } })).toThrow(
      /known or unknown/,
    );
    expect(() =>
      review({
        consumers: [consumer('bad-kind', { processingBound: { kind: 'bad' } })],
      }),
    ).toThrow(/known or missing/);
  });
});
