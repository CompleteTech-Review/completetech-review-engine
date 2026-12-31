import { describe, expect, it } from 'vitest';
import {
  assessRetryWeightedQuotaFit,
  RETRY_WEIGHTED_QUOTA_FIT_VERSION,
  type RetryWeightedQuotaInput,
} from '../src/retry-weighted-quota-fit.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const base: RetryWeightedQuotaInput = {
  groups: [{ id: 'shared', window: 'hour-1', tokenAllowance: 5, memberOperationIds: ['a', 'b'] }],
  operations: [
    {
      id: 'a',
      source,
      quotaGroup: 'shared',
      window: 'hour-1',
      maxOriginalCalls: 2,
      totalAttempts: 2,
      additionalAttemptTokenCosts: [1],
    },
    {
      id: 'b',
      source: { ...source, line: 20 },
      quotaGroup: 'shared',
      window: 'hour-1',
      maxOriginalCalls: 3,
      totalAttempts: 2,
      additionalAttemptTokenCosts: [1],
    },
  ],
};
const run = (input: unknown) => assessRetryWeightedQuotaFit(input as RetryWeightedQuotaInput);

describe('weighted retry quota fit', () => {
  it('matches shared retry counts when every additional attempt costs one token', () => {
    expect(run(base)).toMatchObject({
      validatorVersion: RETRY_WEIGHTED_QUOTA_FIT_VERSION,
      checks: [
        {
          status: 'fits',
          tokenAllowance: 5,
          additionalTokens: 5,
          evidenceLevel: 'static_tool',
          operations: [
            { id: 'a', source, additionalAttempts: 2, additionalTokens: 2 },
            {
              id: 'b',
              source: { ...source, line: 20 },
              additionalAttempts: 3,
              additionalTokens: 3,
            },
          ],
        },
      ],
    });
  });

  it('uses each escalating retry price and excludes initial attempts', () => {
    expect(
      run({
        groups: [{ id: 'g', window: 'day-1', tokenAllowance: 30, memberOperationIds: ['a'] }],
        operations: [
          {
            id: 'a',
            source,
            quotaGroup: 'g',
            window: 'day-1',
            maxOriginalCalls: 2,
            totalAttempts: 4,
            additionalAttemptTokenCosts: [3, 5, 7],
          },
        ],
      }).checks[0],
    ).toMatchObject({ status: 'fits', additionalTokens: 30, excessTokens: 0 });
  });

  it('allows a single attempt with an empty cost vector and accepts exact capacity', () => {
    expect(
      run({
        groups: [{ id: 'g', window: 'day-1', tokenAllowance: 0, memberOperationIds: ['a'] }],
        operations: [
          {
            id: 'a',
            source,
            quotaGroup: 'g',
            window: 'day-1',
            maxOriginalCalls: 100,
            totalAttempts: 1,
            additionalAttemptTokenCosts: [],
          },
        ],
      }).checks[0],
    ).toMatchObject({
      status: 'fits',
      additionalAttempts: 0,
      additionalTokens: 0,
      excessTokens: 0,
    });
  });

  it('marks missing costs, incompatible windows and membership mismatches unknown', () => {
    expect(
      run({
        ...base,
        operations: [
          { ...base.operations[0], additionalAttemptTokenCosts: undefined },
          base.operations[1],
        ],
      }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(
      run({
        ...base,
        operations: [{ ...base.operations[0], window: 'hour-2' }, base.operations[1]],
      }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'incompatible-window' });
    expect(
      run({ ...base, groups: [{ ...base.groups[0], memberOperationIds: ['a'] }] }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'membership-mismatch' });
  });

  it('rejects duplicate group membership and reports contributions in ID order', () => {
    expect(() =>
      run({ ...base, groups: [{ ...base.groups[0], memberOperationIds: ['a', 'a'] }] }),
    ).toThrow('invalid normalized input');
    const result = run({
      ...base,
      groups: [{ ...base.groups[0], memberOperationIds: ['b', 'a'] }],
      operations: [...base.operations].reverse(),
    });
    expect(result.checks[0]?.operations.map(({ id }) => id)).toEqual(['a', 'b']);
  });

  it('keeps missing bounds unknown and detects unsafe products and sums', () => {
    expect(
      run({
        ...base,
        operations: [
          { ...base.operations[0], maxOriginalCalls: undefined, additionalAttemptTokenCosts: [1] },
          { ...base.operations[1], maxOriginalCalls: 0 },
        ],
      }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(
      run({
        groups: [
          {
            id: 'g',
            window: 'day-1',
            tokenAllowance: Number.MAX_SAFE_INTEGER,
            memberOperationIds: ['a'],
          },
        ],
        operations: [
          {
            id: 'a',
            source,
            quotaGroup: 'g',
            window: 'day-1',
            maxOriginalCalls: Number.MAX_SAFE_INTEGER,
            totalAttempts: 2,
            additionalAttemptTokenCosts: [2],
          },
        ],
      }).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
  });
});
