import { describe, expect, it } from 'vitest';
import { assessRetryTimeoutOverlapBudget } from '../src/retry-timeout-overlap-budget.js';

const source = (patch: Record<string, unknown> = {}) => ({
  repository: 'acme.service',
  revision: 'head1',
  path: 'src/client.ts',
  line: 12,
  ...patch,
});
const attempt = (attemptId: string, startMs: number, workLifetimeMs?: number, patch = {}) => ({
  attemptId,
  startMs,
  ...(workLifetimeMs === undefined ? {} : { workLifetimeMs }),
  source: source(),
  ...patch,
});
const assess = (attempts: unknown[], concurrencyLimit = 2) =>
  assessRetryTimeoutOverlapBudget({ attempts, concurrencyLimit } as Parameters<
    typeof assessRetryTimeoutOverlapBudget
  >[0]);

describe('retry timeout overlap budget', () => {
  it('uses half-open intervals so adjacent work does not overlap', () => {
    const result = assess([attempt('a', 0, 5), attempt('b', 5, 5)], 1);
    expect(result).toMatchObject({
      status: 'within-limit',
      peakOutstanding: 1,
    });
    expect(result.firstExceeded).toBeUndefined();
  });

  it('finds long work overlapping later retries and attributes the first excess', () => {
    expect(
      assess([attempt('a', 0, 30), attempt('b', 10, 20), attempt('c', 20, 5)], 2),
    ).toMatchObject({
      status: 'exceeds-limit',
      peakOutstanding: 3,
      firstExceeded: { startMs: 20, endMs: 25, attemptIds: ['a', 'b', 'c'] },
    });
  });

  it('handles equal starts and orders attempt IDs deterministically', () => {
    const records = [attempt('z', 4, 8), attempt('a', 4, 8)];
    expect(assess(records, 1).firstExceeded?.attemptIds).toEqual(['a', 'z']);
    expect(assess(records.slice().reverse(), 1)).toEqual(assess(records, 1));
  });

  it('ends confirmed cancellation at its timestamp', () => {
    expect(
      assess(
        [
          attempt('a', 0, undefined, { cancellation: { status: 'confirmed', atMs: 5 } }),
          attempt('b', 5, 4),
        ],
        1,
      ),
    ).toMatchObject({ status: 'within-limit', peakOutstanding: 1, unknownAttemptIds: [] });
  });

  it('marks missing lifetime unknown while retaining the observed lower bound', () => {
    expect(assess([attempt('known', 0, 5), attempt('unknown', 2)], 1)).toMatchObject({
      status: 'unknown',
      peakOutstanding: 1,
      unknownAttemptIds: ['unknown'],
    });
  });

  it('keeps a proven limit violation conclusive when another lifetime is unknown', () => {
    expect(
      assess([attempt('a', 0, 8), attempt('b', 1, 8), attempt('unknown', 2)], 1),
    ).toMatchObject({
      status: 'exceeds-limit',
      firstExceeded: { attemptIds: ['a', 'b'] },
      unknownAttemptIds: ['unknown'],
    });
  });

  it('reports missing lifetime as bounded by confirmed cancellation', () => {
    expect(
      assess([
        attempt('cancelled', 3, undefined, { cancellation: { status: 'confirmed', atMs: 7 } }),
      ]),
    ).toMatchObject({ status: 'within-limit', peakOutstanding: 1, unknownAttemptIds: [] });
  });

  it('rejects malformed, duplicate and excessive inputs and invalid sources', () => {
    expect(() => assess([attempt('a', -1, 2)])).toThrow('invalid normalized input');
    expect(() => assess([attempt('a', 0, 2), attempt('a', 3, 2)])).toThrow(
      'invalid normalized input',
    );
    expect(() => assess(Array(1001).fill(attempt('a', 0, 2)))).toThrow('invalid normalized input');
    expect(() => assess([attempt('a', 0, 2, { source: source({ line: 0 }) })])).toThrow(
      'invalid normalized input',
    );
    expect(() => assess([], 0)).toThrow('invalid normalized input');
  });

  it('rejects unsafe interval arithmetic and does not mutate caller input', () => {
    const records = [attempt('a', Number.MAX_SAFE_INTEGER, 1)];
    const before = structuredClone(records);
    expect(() => assess(records)).toThrow('invalid normalized input');
    expect(records).toEqual(before);
  });
});
