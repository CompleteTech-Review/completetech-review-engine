import { describe, expect, it } from 'vitest';
import {
  assessRetryQuotaRefillBoundaries,
  type RetryQuotaRefillBoundaryInput,
} from '../src/retry-quota-refill-boundaries.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const base: RetryQuotaRefillBoundaryInput = {
  initialBalance: 3,
  maximumBalance: 3,
  refills: [{ at: 10, amount: 3, source, demandOrder: 'before' }],
  demands: [
    { operationId: 'a', at: 0, amount: 1, source },
    { operationId: 'b', at: 10, amount: 4, source: { ...source, line: 20 } },
  ],
};
const run = (input: unknown) =>
  assessRetryQuotaRefillBoundaries(input as RetryQuotaRefillBoundaryInput);

describe('retry quota refill boundaries', () => {
  it('proves a scheduled deficit despite enough aggregate refill allowance', () => {
    expect(run(base).check).toMatchObject({
      status: 'exceeds',
      firstDeficitAt: 10,
      deficit: 1,
      operations: [
        { operationId: 'a', demand: 1 },
        { operationId: 'b', source: { ...source, line: 20 }, demand: 4 },
      ],
      evidenceLevel: 'static_tool',
    });
  });

  it('discards refill capacity above the ceiling and accepts exact balance', () => {
    expect(
      run({ ...base, demands: [{ operationId: 'a', at: 10, amount: 3, source }] }).check,
    ).toMatchObject({ status: 'fits', endingBalance: 0 });
    expect(
      run({ ...base, demands: [{ operationId: 'a', at: 10, amount: 4, source }] }).check,
    ).toMatchObject({ status: 'exceeds', deficit: 1 });
  });

  it('groups simultaneous competing callers without choosing a losing operation', () => {
    expect(
      run({
        initialBalance: 3,
        maximumBalance: 3,
        refills: [],
        demands: [
          { operationId: 'a', at: 5, amount: 2, source },
          { operationId: 'b', at: 5, amount: 2, source: { ...source, line: 20 } },
        ],
      }).check,
    ).toMatchObject({
      status: 'exceeds',
      deficit: 1,
      operations: [
        { operationId: 'a', demand: 2 },
        { operationId: 'b', demand: 2, source: { ...source, line: 20 } },
      ],
    });
  });

  it('returns unknown for a same-time refill with no explicit demand ordering', () => {
    expect(run({ ...base, refills: [{ at: 10, amount: 1, source }] }).check).toMatchObject({
      status: 'unknown',
      reason: 'ambiguous-timestamp',
    });
  });

  it('returns unknown for missing sources and unsafe counts', () => {
    expect(
      run({ ...base, demands: [{ operationId: 'a', at: 0, amount: 2, source: undefined }] }).check,
    ).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(() => run({ ...base, initialBalance: Number.MAX_SAFE_INTEGER + 1 })).toThrow(
      'invalid normalized input',
    );
    expect(
      run({
        ...base,
        demands: [
          { operationId: 'a', at: 0, amount: Number.MAX_SAFE_INTEGER, source },
          { operationId: 'b', at: 0, amount: 1, source },
        ],
      }).check,
    ).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
  });
});
