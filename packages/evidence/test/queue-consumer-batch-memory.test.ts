import { describe, expect, it } from 'vitest';
import { reviewQueueConsumerBatchMemory } from '../src/queue-consumer-batch-memory.js';

const process = (id: string, after: unknown[], before: unknown[] = []) => ({
  id,
  revision: 'head-1',
  location: { file: 'worker.yaml', line: 8 },
  budgetBytes: 1_000,
  before,
  after,
});

const batch = (
  id: string,
  messagesPerBatch: number,
  bytes: number,
  retainedEncodedBytes?: number,
) => ({
  id,
  messagesPerBatch,
  decodedBytesPerMessage: { kind: 'known', bytes },
  ...(retainedEncodedBytes === undefined ? {} : { retainedEncodedBytes }),
});

describe('offline queue consumer batch memory', () => {
  it('distinguishes one fitting batch from two simultaneous batches crossing the budget', () => {
    const result = reviewQueueConsumerBatchMemory({
      processes: [
        process('single', [batch('a', 10, 80)]),
        process('shared', [batch('a', 10, 60), batch('b', 10, 60)]),
      ],
    });
    expect(result.observations).toMatchObject([
      { process: 'shared', code: 'budget-crossed', after: { decodedBytesUpperBound: '1200' } },
      { process: 'single', code: 'within-budget', after: { decodedBytesUpperBound: '800' } },
    ]);
  });

  it('treats exact budget fit as within budget and keeps encoded bytes separate', () => {
    const result = reviewQueueConsumerBatchMemory({
      processes: [process('worker', [batch('a', 10, 100, 500)])],
    });
    expect(result.observations[0]).toMatchObject({
      code: 'within-budget',
      after: { decodedBytesUpperBound: '1000', retainedEncodedBytes: '500' },
    });
  });

  it('reports missing decoded size and distinguishes a new crossing from a prior crossing', () => {
    const missing = {
      id: 'unknown',
      messagesPerBatch: 4,
      decodedBytesPerMessage: { kind: 'missing' },
    };
    const result = reviewQueueConsumerBatchMemory({
      processes: [
        process('new', [batch('a', 11, 100)]),
        process('old', [batch('a', 11, 100)], [batch('a', 12, 100)]),
        process('unknown', [missing]),
      ],
    });
    expect(result.observations).toMatchObject([
      { process: 'new', code: 'budget-crossed' },
      { process: 'old', code: 'budget-already-crossed' },
      { process: 'unknown', code: 'decoded-size-missing' },
    ]);
  });

  it('uses exact arithmetic beyond safe integer products and does not combine unrelated processes', () => {
    const result = reviewQueueConsumerBatchMemory({
      processes: [
        {
          ...process('large', [batch('a', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)]),
          budgetBytes: 9_007_199_254_740_991,
        },
        process('other', [batch('b', 5, 100)]),
      ],
    });
    expect(result.observations[0]?.after.decodedBytesUpperBound).toBe(
      '81129638414606663681390495662081',
    );
    expect(result.observations[0]?.code).toBe('budget-crossed');
    expect(result.observations[1]).toMatchObject({
      process: 'other',
      code: 'within-budget',
      after: { decodedBytesUpperBound: '500' },
    });
  });

  it('rejects duplicate process and batch identities', () => {
    expect(() =>
      reviewQueueConsumerBatchMemory({ processes: [process('same', []), process('same', [])] }),
    ).toThrow(/duplicate process identity/);
    expect(() =>
      reviewQueueConsumerBatchMemory({
        processes: [process('p', [batch('same', 1, 1), batch('same', 2, 1)])],
      }),
    ).toThrow(/duplicate batch identity/);
  });
});
