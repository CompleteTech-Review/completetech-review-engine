import { describe, expect, it } from 'vitest';
import { reviewQueuePrefetchMemoryFit } from '../src/queue-prefetch-memory-fit.js';

const row = (overrides: Record<string, unknown> = {}) => ({
  queue: { scope: 'billing', name: 'invoices' },
  consumer: { group: 'workers', name: 'handler' },
  replica: 'pod-a',
  revision: 'config@head',
  location: { file: 'queue.yaml', line: 12 },
  prefetch: { kind: 'finite', value: 10, semantics: 'per-consumer' },
  residentBytesPerMessage: { kind: 'known', value: 100 },
  independentWindows: { kind: 'known', value: 1 },
  prefetchWindowId: 'consumer-window',
  budgetScope: 'process',
  budgetScopeId: 'worker',
  budget: { kind: 'known', value: 1000 },
  ...overrides,
});
const review = (...entries: unknown[]) => reviewQueuePrefetchMemoryFit({ entries });

describe('offline queue prefetch memory fit', () => {
  it('accepts an exact budget and reports a precise excess with source locations', () => {
    expect(review(row()).observations[0]).toMatchObject({
      code: 'within-budget',
      bufferedBytes: '1000',
      budgetBytes: 1000,
      evidenceLevel: 'model_inferred',
    });
    expect(
      review(row({ prefetch: { kind: 'finite', value: 11, semantics: 'per-consumer' } }))
        .observations[0],
    ).toMatchObject({
      code: 'budget-exceeded',
      bufferedBytes: '1100',
      excessBytes: '100',
      sources: [{ file: 'queue.yaml', line: 12 }],
    });
  });

  it('keeps process budgets replica local without multiplying by replica count', () => {
    const result = review(
      row(),
      row({ replica: 'pod-b', budgetScopeId: 'worker', prefetchWindowId: 'other' }),
    );
    expect(result.observations).toHaveLength(2);
    expect(
      result.observations.every(
        (item) => item.code === 'within-budget' && item.bufferedBytes === '1000',
      ),
    ).toBe(true);
  });

  it('counts one shared channel window once and separate consumer windows independently', () => {
    const shared = {
      prefetch: { kind: 'finite', value: 10, semantics: 'per-channel' },
      prefetchWindowId: 'channel-1',
      budget: { kind: 'known', value: 1000 },
    };
    expect(
      review(row(shared), row({ ...shared, consumer: { group: 'other', name: 'consumer' } }))
        .observations[0],
    ).toMatchObject({ code: 'within-budget', bufferedBytes: '1000' });
    expect(
      review(
        row({
          prefetch: { kind: 'finite', value: 10, semantics: 'per-channel' },
        }),
        row({ consumer: { group: 'other', name: 'consumer' }, prefetchWindowId: 'window-2' }),
      ).observations[0],
    ).toMatchObject({ code: 'budget-exceeded', bufferedBytes: '2000', excessBytes: '1000' });
  });

  it('preserves products larger than safe integers exactly', () => {
    expect(
      review(
        row({
          prefetch: { kind: 'finite', value: 1_000_000_000, semantics: 'per-consumer' },
          residentBytesPerMessage: { kind: 'known', value: 1_000_000_000 },
          independentWindows: { kind: 'known', value: 10 },
          budget: { kind: 'known', value: 1 },
        }),
      ).observations[0],
    ).toMatchObject({
      code: 'budget-exceeded',
      bufferedBytes: '10000000000000000000',
      excessBytes: '9999999999999999999',
    });
  });

  it('distinguishes unbounded, unspecified, missing size and missing windows', () => {
    expect(
      review(row({ prefetch: { kind: 'unbounded', semantics: 'per-consumer' } })).observations[0]
        ?.code,
    ).toBe('unbounded-prefetch');
    expect(
      review(row({ prefetch: { kind: 'finite', value: 10, semantics: 'unknown' } })).observations[0]
        ?.code,
    ).toBe('semantics-unknown');
    expect(
      review(row({ residentBytesPerMessage: { kind: 'missing' } })).observations[0]?.code,
    ).toBe('resident-size-missing');
    expect(review(row({ independentWindows: { kind: 'missing' } })).observations[0]?.code).toBe(
      'window-count-missing',
    );
  });

  it('reports conflicting window and budget observations and rejects mixed revisions', () => {
    expect(
      review(
        row({ prefetch: { kind: 'finite', value: 10, semantics: 'per-channel' } }),
        row({
          prefetch: { kind: 'finite', value: 11, semantics: 'per-channel' },
          prefetchWindowId: 'consumer-window',
        }),
      ).observations[0]?.code,
    ).toBe('conflicting-observations');
    expect(
      review(row(), row({ budget: { kind: 'known', value: 2000 } })).observations[0]?.code,
    ).toBe('conflicting-observations');
    expect(() => review(row(), row({ revision: 'config@other' }))).toThrow(/mixed revisions/);
  });
});
