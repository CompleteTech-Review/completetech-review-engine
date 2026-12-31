import { describe, expect, it } from 'vitest';
import { reviewQueueBatchFillTime } from '../src/queue-batch-fill-time.js';

const entry = (name: string, overrides: Record<string, unknown> = {}) => ({
  scope: 'billing',
  name,
  revision: 'queues@head01',
  location: { file: 'queues.yaml', line: 8 },
  minimumBatchSize: 4,
  arrivalIntervalMilliseconds: 100,
  flushTimeoutMilliseconds: 250,
  ...overrides,
});
const review = (queues: unknown[]) => reviewQueueBatchFillTime({ queues });

describe('offline queue batch fill time', () => {
  it('models first arrival at zero and subsequent arrivals at a fixed interval', () => {
    expect(review([entry('before')]).observations[0]).toMatchObject({
      code: 'timeout-before-batch',
      evidenceLevel: 'model_inferred',
      earliestFullBatchMilliseconds: '300',
      accumulatedStrictlyBeforeTimeout: '3',
    });
    expect(
      review([entry('early', { flushTimeoutMilliseconds: 400 })]).observations[0],
    ).toMatchObject({
      code: 'batch-before-timeout',
      earliestFullBatchMilliseconds: '300',
      accumulatedStrictlyBeforeTimeout: '4',
    });
  });

  it('reports batch one immediately, including a zero timeout tie', () => {
    expect(review([entry('one', { minimumBatchSize: 1 })]).observations[0]).toMatchObject({
      code: 'batch-before-timeout',
      earliestFullBatchMilliseconds: '0',
      accumulatedStrictlyBeforeTimeout: '3',
    });
    expect(
      review([entry('one-zero', { minimumBatchSize: 1, flushTimeoutMilliseconds: 0 })])
        .observations[0],
    ).toMatchObject({
      code: 'tie',
      earliestFullBatchMilliseconds: '0',
      accumulatedStrictlyBeforeTimeout: '0',
    });
  });

  it('keeps exact ties distinct and excludes the timeout instant from the strict count', () => {
    expect(review([entry('tie', { flushTimeoutMilliseconds: 300 })]).observations[0]).toMatchObject(
      {
        code: 'tie',
        earliestFullBatchMilliseconds: '300',
        accumulatedStrictlyBeforeTimeout: '3',
      },
    );
  });

  it('handles long idle intervals and exact arithmetic beyond safe Number products', () => {
    expect(
      review([
        entry('idle', {
          minimumBatchSize: 3,
          arrivalIntervalMilliseconds: Number.MAX_SAFE_INTEGER,
          flushTimeoutMilliseconds: 1,
        }),
      ]).observations[0],
    ).toMatchObject({
      code: 'timeout-before-batch',
      earliestFullBatchMilliseconds: '18014398509481982',
      accumulatedStrictlyBeforeTimeout: '1',
    });
  });

  it('marks incomplete settings and sorts results independent of input permutation', () => {
    const a = entry('a');
    const incomplete = {
      scope: 'billing',
      name: 'b',
      revision: 'queues@head01',
      location: { file: 'queues.yaml' },
      minimumBatchSize: 2,
    };
    const forward = review([a, incomplete]);
    const reverse = review([incomplete, a]);
    expect(forward).toEqual(reverse);
    expect(forward.observations[1]).toMatchObject({
      code: 'incomplete-settings',
      queue: { name: 'b' },
    });
  });

  it('rejects malformed identities, values, locations, unknown keys and duplicate policy identities', () => {
    for (const bad of [
      entry('bad-batch', { minimumBatchSize: 0 }),
      entry('bad-interval', { arrivalIntervalMilliseconds: 0 }),
      entry('bad-timeout', { flushTimeoutMilliseconds: Number.MAX_SAFE_INTEGER + 1 }),
      entry('bad-line', { location: { file: 'queues.yaml', line: 0 } }),
      { ...entry('extra'), unexpected: true },
      { ...entry('missing'), scope: undefined },
    ])
      expect(() => review([bad])).toThrow();
    expect(() => review([entry('duplicate'), entry('duplicate')])).toThrow(/Duplicate/);
    expect(() => reviewQueueBatchFillTime({ queues: [], extra: true })).toThrow(/unexpected/);
  });
});
