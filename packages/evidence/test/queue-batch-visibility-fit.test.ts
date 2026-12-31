import { describe, expect, it } from 'vitest';
import { reviewQueueBatchVisibilityFit } from '../src/queue-batch-visibility-fit.js';

const headSha = 'a'.repeat(40);
const base = {
  queue: { scope: 'billing', name: 'invoices' },
  revision: 'base',
  location: { file: 'queue.yaml', line: 7 },
  batchSize: 10,
  parallelSlots: 3,
  perWaveDurationMs: 100,
  acknowledgementAllowanceMs: 20,
  visibilityWindowMs: 320,
  renewal: 'none',
};
const review = (before: unknown[], after: unknown[], overrides: Record<string, unknown> = {}) =>
  reviewQueueBatchVisibilityFit({
    headSha,
    commonVisibilityStart: true,
    fixedProcessingModel: true,
    before,
    after,
    ...overrides,
  });

describe('offline queue batch visibility fit', () => {
  it('computes ceiling waves and accepts an exactly fitting budget', () => {
    const result = review([], [{ ...base, visibilityWindowMs: 420 }]);
    expect(result.observations).toEqual([]);
    const exceeded = review([], [{ ...base, visibilityWindowMs: 419 }]);
    expect(exceeded.observations[0]).toMatchObject({
      code: 'window-exceeded-unverified',
      waves: 4,
      totalDurationMs: 420,
      excessMs: 1,
    });
  });

  it('reports a newly exceeded retained queue window with all calculation inputs', () => {
    const before = { ...base, visibilityWindowMs: 420 };
    const after = { ...base, batchSize: 11, revision: 'head', visibilityWindowMs: 320 };
    expect(review([before], [after]).observations[0]).toMatchObject({
      code: 'window-newly-exceeded',
      waves: 4,
      totalDurationMs: 420,
      excessMs: 100,
      evidenceLevel: 'model_inferred',
      headSha,
      revision: 'head',
    });
  });

  it('accounts for parallelism changes and reports already exceeded windows', () => {
    const before = { ...base, visibilityWindowMs: 200, parallelSlots: 5 };
    const after = { ...base, revision: 'head', visibilityWindowMs: 220, parallelSlots: 2 };
    expect(review([before], [after]).observations[0]).toMatchObject({
      code: 'window-already-exceeded',
      waves: 5,
      totalDurationMs: 520,
      excessMs: 300,
    });
  });

  it('uses explicit guaranteed effective window for dynamic renewal', () => {
    const result = review(
      [],
      [{ ...base, renewal: 'dynamic-guaranteed', visibilityWindowMs: 420 }],
    );
    expect(result.observations).toEqual([]);
    const unavailable = review([], [{ ...base, renewal: 'dynamic-unbounded' }]);
    expect(unavailable.observations[0]).toMatchObject({ code: 'unavailable' });
  });

  it('requires common start and fixed processing assumptions', () => {
    expect(review([], [base], { commonVisibilityStart: false }).observations[0]).toMatchObject({
      code: 'unavailable',
    });
    expect(review([], [base], { fixedProcessingModel: false }).observations[0]).toMatchObject({
      code: 'unavailable',
    });
  });

  it('sorts diagnostics independently of input order', () => {
    const a = { ...base, queue: { scope: 'a', name: 'q' }, visibilityWindowMs: 1 };
    const z = { ...base, queue: { scope: 'z', name: 'q' }, visibilityWindowMs: 1 };
    expect(review([], [z, a]).observations.map((item) => item.queue.scope)).toEqual(['a', 'z']);
    expect(review([], [a, z]).observations).toEqual(review([], [z, a]).observations);
  });

  it.each([
    [null],
    [{ ...base, parallelSlots: 0 }],
    [{ ...base, batchSize: 1.5 }],
    [{ ...base, visibilityWindowMs: -1 }],
    [{ ...base, extra: true }],
  ])('rejects malformed input %j', (row) => {
    expect(() => review([], [row])).toThrow('Invalid queue batch visibility fit input');
  });

  it('rejects duplicate queue records and oversized arrays', () => {
    expect(() => review([], [base, base])).toThrow('Duplicate queue batch identity');
    expect(() =>
      review(
        [],
        Array.from({ length: 1001 }, (_, i) => ({
          ...base,
          queue: { scope: 's', name: String(i) },
        })),
      ),
    ).toThrow('at most 1000');
  });
});
