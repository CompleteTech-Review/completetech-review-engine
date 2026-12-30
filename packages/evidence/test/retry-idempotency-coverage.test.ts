import { describe, expect, it } from 'vitest';
import {
  compareRetryIdempotencyCoverage,
  RETRY_IDEMPOTENCY_COVERAGE_VERSION,
  type RetryIdempotencySnapshot,
} from '../src/retry-idempotency-coverage.js';

const operation = (revision: string, values: Record<string, unknown> = {}) => ({
  operationId: 'charge',
  source: { repository: 'acme.payments', revision, path: 'src/charge.ts', line: 8 },
  idempotent: false,
  deduplicationGuarantee: true,
  totalAttempts: 2,
  ...values,
});
const snapshots = (
  beforeValues: Record<string, unknown> = {},
  afterValues: Record<string, unknown> = {},
): { before: RetryIdempotencySnapshot; after: RetryIdempotencySnapshot } => ({
  before: {
    repository: 'acme.payments',
    revision: 'base1',
    complete: true,
    operations: [operation('base1', beforeValues)],
  },
  after: {
    repository: 'acme.payments',
    revision: 'head1',
    complete: true,
    operations: [operation('head1', afterValues)],
  },
});
const compare = (values: ReturnType<typeof snapshots>) =>
  compareRetryIdempotencyCoverage({ ...values, retainedOperationIds: ['charge'] });

describe('retry idempotency coverage', () => {
  it('reports a lost guarantee while retries remain possible and preserves normalized location', () => {
    expect(compare(snapshots({}, { deduplicationGuarantee: false }))).toMatchObject({
      version: RETRY_IDEMPOTENCY_COVERAGE_VERSION,
      status: 'complete',
      evidenceLevel: 'static_tool',
      findings: [
        {
          operationId: 'charge',
          code: 'deduplication-guarantee-lost',
          guaranteeStatus: 'disabled',
          totalAttempts: 2,
          source: {
            repository: 'acme.payments',
            revision: 'head1',
            path: 'src/charge.ts',
            line: 8,
          },
          evidenceLevel: 'static_tool',
        },
      ],
      unassessable: [],
    });
    expect(
      compare(snapshots({}, { deduplicationGuarantee: undefined })).findings[0]?.guaranteeStatus,
    ).toBe('missing');
  });

  it('reports newly enabled bounded or unbounded retries without a guarantee, but not one attempt', () => {
    expect(
      compare(
        snapshots({ totalAttempts: 1 }, { totalAttempts: 2, deduplicationGuarantee: undefined }),
      ).findings,
    ).toMatchObject([{ code: 'retry-enabled-without-guarantee', guaranteeStatus: 'missing' }]);
    expect(
      compare(
        snapshots({ totalAttempts: 1 }, { totalAttempts: null, deduplicationGuarantee: false }),
      ).findings,
    ).toMatchObject([{ code: 'retry-enabled-without-guarantee', totalAttempts: null }]);
    expect(
      compare(snapshots({ totalAttempts: 1 }, { totalAttempts: 1, deduplicationGuarantee: false }))
        .findings,
    ).toEqual([]);
  });

  it('does not flag idempotent operations or infer safety from HTTP methods', () => {
    expect(
      compare(snapshots({ idempotent: true }, { idempotent: true, deduplicationGuarantee: false }))
        .findings,
    ).toEqual([]);
    expect(
      compare(snapshots({}, { method: 'GET', deduplicationGuarantee: false })).findings,
    ).toHaveLength(1);
  });

  it('handles partial inventories and missing declarations as unassessable', () => {
    const sample = snapshots();
    const incomplete: { before: RetryIdempotencySnapshot; after: RetryIdempotencySnapshot } = {
      before: { ...sample.before, complete: false },
      after: sample.after,
    };
    expect(compare(incomplete)).toMatchObject({
      status: 'inconclusive',
      findings: [],
      unassessable: [{ reason: 'incomplete-snapshot' }],
    });
    expect(
      compare(snapshots({ idempotent: undefined }, { deduplicationGuarantee: false })).unassessable,
    ).toMatchObject([{ reason: 'missing-safety-declaration' }]);
    expect(
      compare({ before: sample.before, after: { ...sample.after, operations: [] } }),
    ).toMatchObject({
      unassessable: [{ reason: 'missing-operation' }],
    });
  });

  it('rejects duplicate operation identities and malformed retained identities', () => {
    const sample = snapshots();
    expect(() =>
      compareRetryIdempotencyCoverage({
        before: { ...sample.before, operations: [operation('base1'), operation('base1')] },
        after: sample.after,
        retainedOperationIds: ['charge'],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareRetryIdempotencyCoverage({ ...sample, retainedOperationIds: ['charge', 'charge'] }),
    ).toThrow('invalid normalized input');
  });
});
