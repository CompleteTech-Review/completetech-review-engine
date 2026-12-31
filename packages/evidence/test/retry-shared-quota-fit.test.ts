import { describe, expect, it } from 'vitest';
import {
  assessRetrySharedQuotaFit,
  RETRY_SHARED_QUOTA_FIT_VERSION,
  type RetrySharedQuotaInput,
} from '../src/retry-shared-quota-fit.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const base: RetrySharedQuotaInput = {
  groups: [{ id: 'shared', window: 'hour-1', retryAllowance: 5, memberOperationIds: ['a', 'b'] }],
  operations: [
    {
      id: 'a',
      source,
      quotaGroup: 'shared',
      window: 'hour-1',
      maxOriginalCalls: 2,
      totalAttempts: 2,
    },
    {
      id: 'b',
      source: { ...source, line: 20 },
      quotaGroup: 'shared',
      window: 'hour-1',
      maxOriginalCalls: 3,
      totalAttempts: 2,
    },
  ],
};
const run = (input: unknown) => assessRetrySharedQuotaFit(input as RetrySharedQuotaInput);

describe('shared retry quota fit', () => {
  it('adds concurrent contributors’ additional attempts and preserves source breakdown', () => {
    expect(run(base)).toMatchObject({
      validatorVersion: RETRY_SHARED_QUOTA_FIT_VERSION,
      checks: [
        {
          status: 'fits',
          retryAllowance: 5,
          additionalAttempts: 5,
          evidenceLevel: 'static_tool',
          operations: [
            { source, maxOriginalCalls: 2, totalAttempts: 2, additionalAttempts: 2 },
            { source: { ...source, line: 20 }, additionalAttempts: 3 },
          ],
        },
      ],
    });
  });

  it('counts no retries for a single-attempt operation and accepts the exact boundary', () => {
    const result = run({
      ...base,
      groups: [
        { id: 'shared', window: 'hour-1', retryAllowance: 6, memberOperationIds: ['a', 'b', 'c'] },
      ],
      operations: [
        ...base.operations,
        {
          id: 'c',
          source: { ...source, line: 30 },
          quotaGroup: 'shared',
          window: 'hour-1',
          maxOriginalCalls: 100,
          totalAttempts: 1,
        },
      ],
    });
    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      additionalAttempts: 5,
      excessAttempts: 0,
    });
  });

  it('reports excess over the collective allowance', () => {
    expect(
      run({
        ...base,
        groups: [{ ...base.groups[0], retryAllowance: 4 }],
      }).checks[0],
    ).toMatchObject({
      status: 'exceeds',
      additionalAttempts: 5,
      excessAttempts: 1,
    });
  });

  it('marks changed group membership and incompatible windows unknown', () => {
    expect(
      run({
        ...base,
        groups: [{ ...base.groups[0], memberOperationIds: ['a'] }],
        operations: [{ ...base.operations[0], quotaGroup: 'other' }],
      }).checks[0],
    ).toMatchObject({
      status: 'unknown',
      reason: 'membership-mismatch',
    });
    expect(
      run({
        ...base,
        operations: [{ ...base.operations[0], window: 'hour-2' }, base.operations[1]],
      }).checks[0],
    ).toMatchObject({
      status: 'unknown',
      reason: 'incompatible-window',
    });
  });

  it('keeps unknown call bounds unknown and detects unsafe sums', () => {
    expect(
      run({
        ...base,
        groups: [{ ...base.groups[0], memberOperationIds: ['a'] }],
        operations: [{ ...base.operations[0], maxOriginalCalls: undefined }],
      }).checks[0],
    ).toMatchObject({
      status: 'unknown',
      reason: 'missing-evidence',
    });
    expect(
      run({
        ...base,
        groups: [
          { ...base.groups[0], retryAllowance: Number.MAX_SAFE_INTEGER, memberOperationIds: ['a'] },
        ],
        operations: [
          { ...base.operations[0], maxOriginalCalls: Number.MAX_SAFE_INTEGER, totalAttempts: 3 },
        ],
      }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
  });

  it('rejects oversized and malformed normalized inputs', () => {
    expect(() =>
      run({ groups: base.groups, operations: Array(1001).fill(base.operations[0]) }),
    ).toThrow('invalid normalized input');
    expect(() => run({ ...base, groups: [{ ...base.groups[0], id: '../bad' }] })).toThrow(
      'invalid normalized input',
    );
  });
});
