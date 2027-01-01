import { describe, expect, it } from 'vitest';
import {
  assessRetryQuotaCarryover,
  RETRY_QUOTA_CARRYOVER_VERSION,
  type RetryQuotaCarryoverInput,
} from '../src/retry-quota-carryover.js';

const source = {
  repository: 'repo',
  revision: 'abc123',
  path: 'src/retry.ts',
  line: 12,
};

const baseBucket = {
  bucketId: 'shared-api',
  initialBalance: 10,
  maximumBalance: 10,
  startAt: 0,
  refillInterval: 10,
  refillAmount: 4,
  source,
};

const run = (input: unknown) => assessRetryQuotaCarryover(input as RetryQuotaCarryoverInput);

describe('retry quota carryover', () => {
  it('identifies the first shortfall attributable to prior consumption', () => {
    const result = run({
      buckets: [baseBucket],
      demands: [
        {
          operationId: 'op-1',
          bucketId: 'shared-api',
          burstId: 'burst-1',
          at: 0,
          amount: 8,
          source,
        },
        {
          operationId: 'op-2',
          bucketId: 'shared-api',
          burstId: 'burst-2',
          at: 10,
          amount: 8,
          source: { ...source, line: 24 },
        },
        {
          operationId: 'op-3',
          bucketId: 'shared-api',
          burstId: 'burst-3',
          at: 20,
          amount: 9,
          source: { ...source, line: 36 },
        },
      ],
    });

    expect(result.validatorVersion).toBe(RETRY_QUOTA_CARRYOVER_VERSION);
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]).toMatchObject({
      bucketId: 'shared-api',
      status: 'exceeds-carryover',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_QUOTA_CARRYOVER_VERSION,
      firstCarryoverShortfall: {
        at: 10,
        burstIds: ['burst-2'],
        demandTokens: 8,
        carriedAvailableTokens: 6,
        isolatedAvailableTokens: 10,
        shortfall: 2,
      },
      bursts: [
        {
          at: 0,
          burstIds: ['burst-1'],
          status: 'fits',
          demandTokens: 8,
          carriedAvailableTokens: 10,
          isolatedAvailableTokens: 10,
          carriedShortfall: 0,
          isolatedShortfall: 0,
          endingBalance: 2,
        },
        {
          at: 10,
          burstIds: ['burst-2'],
          status: 'exceeds-carryover',
          demandTokens: 8,
          carriedAvailableTokens: 6,
          isolatedAvailableTokens: 10,
          carriedShortfall: 2,
          isolatedShortfall: 0,
          endingBalance: 0,
        },
        {
          at: 20,
          burstIds: ['burst-3'],
          status: 'exceeds-carryover',
          demandTokens: 9,
          carriedAvailableTokens: 4,
          isolatedAvailableTokens: 10,
          carriedShortfall: 5,
          isolatedShortfall: 0,
          endingBalance: 0,
        },
      ],
    });
  });

  it('tracks refill lost at the capacity ceiling and accepts exact balance equality', () => {
    const result = run({
      buckets: [baseBucket],
      demands: [
        {
          operationId: 'op-1',
          bucketId: 'shared-api',
          burstId: 'burst-1',
          at: 0,
          amount: 2,
          source,
        },
        {
          operationId: 'op-2',
          bucketId: 'shared-api',
          burstId: 'burst-2',
          at: 10,
          amount: 10,
          source,
        },
      ],
    });

    expect(result.checks[0]).toMatchObject({
      bucketId: 'shared-api',
      status: 'fits',
      endingBalance: 0,
      bursts: [
        {
          at: 0,
          status: 'fits',
          demandTokens: 2,
          carriedAvailableTokens: 10,
          isolatedAvailableTokens: 10,
          refillLostAtCapacity: false,
          refillLostTokens: 0,
          endingBalance: 8,
        },
        {
          at: 10,
          status: 'fits',
          demandTokens: 10,
          carriedAvailableTokens: 10,
          isolatedAvailableTokens: 10,
          refillLostAtCapacity: true,
          refillLostTokens: 2,
          endingBalance: 0,
        },
      ],
    });
  });

  it('groups simultaneous demand without assigning winners among competing callers', () => {
    const result = run({
      buckets: [{ ...baseBucket, initialBalance: 6, maximumBalance: 6, refillAmount: 2 }],
      demands: [
        {
          operationId: 'op-a',
          bucketId: 'shared-api',
          burstId: 'burst-1',
          at: 0,
          amount: 4,
          source,
        },
        {
          operationId: 'op-b',
          bucketId: 'shared-api',
          burstId: 'burst-a',
          at: 10,
          amount: 3,
          source: { ...source, line: 20 },
        },
        {
          operationId: 'op-c',
          bucketId: 'shared-api',
          burstId: 'burst-b',
          at: 10,
          amount: 3,
          source: { ...source, line: 30 },
        },
      ],
    });

    const check = result.checks[0]!;
    expect(check).toMatchObject({
      status: 'exceeds-carryover',
      firstCarryoverShortfall: {
        at: 10,
        burstIds: ['burst-a', 'burst-b'],
        demandTokens: 6,
        carriedAvailableTokens: 4,
        isolatedAvailableTokens: 6,
        shortfall: 2,
      },
    });
    const simultaneous = check.bursts[1]!;
    expect(simultaneous.operations).toEqual([
      {
        operationId: 'op-b',
        burstId: 'burst-a',
        demand: 3,
        source: { ...source, line: 20 },
      },
      {
        operationId: 'op-c',
        burstId: 'burst-b',
        demand: 3,
        source: { ...source, line: 30 },
      },
    ]);
    expect(JSON.stringify(simultaneous)).not.toMatch(/winner|loser|rejected/i);
  });

  it('distinguishes isolated shortfalls from carryover shortfalls', () => {
    const result = run({
      buckets: [baseBucket],
      demands: [
        {
          operationId: 'op-1',
          bucketId: 'shared-api',
          burstId: 'burst-1',
          at: 0,
          amount: 12,
          source,
        },
      ],
    });

    expect(result.checks[0]).toMatchObject({
      status: 'exceeds-isolated',
      bursts: [
        {
          at: 0,
          status: 'exceeds-isolated',
          demandTokens: 12,
          carriedAvailableTokens: 10,
          isolatedAvailableTokens: 10,
          carriedShortfall: 2,
          isolatedShortfall: 2,
          endingBalance: 0,
        },
      ],
    });
    expect(result.checks[0]!.firstCarryoverShortfall).toBeUndefined();
  });

  it('keeps buckets independent across separate bucketIds', () => {
    const result = run({
      buckets: [
        baseBucket,
        {
          bucketId: 'webhook',
          initialBalance: 5,
          maximumBalance: 5,
          startAt: 0,
          refillInterval: 10,
          refillAmount: 5,
          source: { ...source, path: 'src/webhook.ts' },
        },
      ],
      demands: [
        {
          operationId: 'op-api-1',
          bucketId: 'shared-api',
          burstId: 'b1',
          at: 0,
          amount: 10,
          source,
        },
        {
          operationId: 'op-api-2',
          bucketId: 'shared-api',
          burstId: 'b2',
          at: 10,
          amount: 5,
          source,
        },
        {
          operationId: 'op-wh-1',
          bucketId: 'webhook',
          burstId: 'w1',
          at: 0,
          amount: 5,
          source: { ...source, path: 'src/webhook.ts' },
        },
        {
          operationId: 'op-wh-2',
          bucketId: 'webhook',
          burstId: 'w2',
          at: 10,
          amount: 5,
          source: { ...source, path: 'src/webhook.ts' },
        },
      ],
    });

    expect(result.checks.find((c) => c.bucketId === 'shared-api')).toMatchObject({
      status: 'exceeds-carryover',
      firstCarryoverShortfall: {
        at: 10,
        demandTokens: 5,
        carriedAvailableTokens: 4,
        isolatedAvailableTokens: 10,
        shortfall: 1,
      },
    });
    expect(result.checks.find((c) => c.bucketId === 'webhook')).toMatchObject({
      status: 'fits',
      endingBalance: 0,
    });
  });

  it('handles long idle gaps in O(1) without losing cap semantics or overflowing', () => {
    const result = run({
      buckets: [
        {
          ...baseBucket,
          refillInterval: 1,
          refillAmount: 5,
        },
      ],
      demands: [
        { operationId: 'op-1', bucketId: 'shared-api', burstId: 'b1', at: 0, amount: 10, source },
        {
          operationId: 'op-2',
          bucketId: 'shared-api',
          burstId: 'b2',
          at: 10_000_000_000,
          amount: 10,
          source,
        },
      ],
    });

    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      endingBalance: 0,
      bursts: [
        { at: 0, carriedAvailableTokens: 10, refillLostAtCapacity: false },
        {
          at: 10_000_000_000,
          carriedAvailableTokens: 10,
          isolatedAvailableTokens: 10,
          refillLostAtCapacity: true,
          endingBalance: 0,
        },
      ],
    });
  });

  it('returns unknown for incomplete timing, missing evidence, and ambiguous burst timestamps', () => {
    const missingDemandTime = run({
      buckets: [baseBucket],
      demands: [{ operationId: 'op-1', bucketId: 'shared-api', burstId: 'b1', amount: 1, source }],
    });
    expect(missingDemandTime.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-timing',
      evidenceLevel: 'static_tool',
    });

    const missingStartAt = run({
      buckets: [{ ...baseBucket, startAt: undefined }],
      demands: [
        { operationId: 'op-1', bucketId: 'shared-api', burstId: 'b1', at: 0, amount: 1, source },
      ],
    });
    expect(missingStartAt.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-timing',
    });

    const demandBeforeStart = run({
      buckets: [{ ...baseBucket, startAt: 10 }],
      demands: [
        { operationId: 'op-1', bucketId: 'shared-api', burstId: 'b1', at: 5, amount: 1, source },
      ],
    });
    expect(demandBeforeStart.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-timing',
    });

    const splitBurstTimestamp = run({
      buckets: [baseBucket],
      demands: [
        { operationId: 'op-1', bucketId: 'shared-api', burstId: 'b1', at: 0, amount: 2, source },
        { operationId: 'op-2', bucketId: 'shared-api', burstId: 'b1', at: 10, amount: 2, source },
      ],
    });
    expect(splitBurstTimestamp.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'incomplete-timing',
    });

    const missingAmount = run({
      buckets: [baseBucket],
      demands: [{ operationId: 'op-1', bucketId: 'shared-api', burstId: 'b1', at: 0, source }],
    });
    expect(missingAmount.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-evidence',
    });

    const missingSource = run({
      buckets: [baseBucket],
      demands: [{ operationId: 'op-1', bucketId: 'shared-api', burstId: 'b1', at: 0, amount: 1 }],
    });
    expect(missingSource.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-evidence',
    });

    const initialExceedsMax = run({
      buckets: [{ ...baseBucket, initialBalance: 12, maximumBalance: 10 }],
      demands: [],
    });
    expect(initialExceedsMax.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-evidence',
    });
  });

  it('rejects malformed inputs, duplicate IDs, unknown buckets, and unsafe integers', () => {
    expect(() => run(null)).toThrow('invalid normalized input');
    expect(() =>
      run({
        buckets: [{ ...baseBucket, refillInterval: 0 }],
        demands: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        buckets: [baseBucket],
        demands: [
          {
            operationId: 'op-1',
            bucketId: 'other-bucket',
            burstId: 'b1',
            at: 0,
            amount: 1,
            source,
          },
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        buckets: [baseBucket],
        demands: [
          { operationId: 'dup', bucketId: 'shared-api', burstId: 'b1', at: 0, amount: 1, source },
          { operationId: 'dup', bucketId: 'shared-api', burstId: 'b2', at: 10, amount: 1, source },
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        buckets: [{ ...baseBucket, initialBalance: Number.MAX_SAFE_INTEGER + 1 }],
        demands: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        buckets: [baseBucket],
        demands: Array.from({ length: 1001 }, (_, i) => ({
          operationId: `op-${i}`,
          bucketId: 'shared-api',
          burstId: 'b1',
          at: 0,
          amount: 1,
          source,
        })),
      }),
    ).toThrow('invalid normalized input');
  });

  it('returns unknown when simultaneous demand sum exceeds safe integer precision', () => {
    const result = run({
      buckets: [baseBucket],
      demands: [
        {
          operationId: 'op-1',
          bucketId: 'shared-api',
          burstId: 'b1',
          at: 0,
          amount: Number.MAX_SAFE_INTEGER,
          source,
        },
        {
          operationId: 'op-2',
          bucketId: 'shared-api',
          burstId: 'b1',
          at: 0,
          amount: 1,
          source,
        },
      ],
    });
    expect(result.checks[0]).toMatchObject({
      status: 'unknown',
      reason: 'unsafe-arithmetic',
    });
  });
});
