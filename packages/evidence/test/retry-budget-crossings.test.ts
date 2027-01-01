import { describe, expect, it } from 'vitest';
import { assessRetryTimeEnvelopes } from '../src/retry-time-envelope.js';
import { assessRetryTimeEnvelopeCrossings } from '../src/retry-budget-crossings.js';

const policy = (revision: string, values: Record<string, unknown> = {}) => ({
  policyId: 'charge',
  source: { repository: 'acme.payments', revision, path: 'src/charge.ts', line: 8 },
  totalAttempts: 2,
  perAttemptMs: 20,
  retryDelayBoundsMs: [{ max: 5 }],
  deadlineMs: 50,
  ...values,
});
const snapshots = (
  beforePolicies: ReturnType<typeof policy>[] = [policy('base1')],
  afterPolicies: ReturnType<typeof policy>[] = [policy('head1')],
) => ({
  before: {
    repository: 'acme.payments',
    revision: 'base1',
    complete: true,
    policies: beforePolicies,
  },
  after: {
    repository: 'acme.payments',
    revision: 'head1',
    complete: true,
    policies: afterPolicies,
  },
});

describe('retry budget crossings', () => {
  it('detects a crossing caused by combined attempt-count and timeout changes', () => {
    const result = assessRetryTimeEnvelopeCrossings({
      ...snapshots(
        [
          policy('base1', {
            totalAttempts: 2,
            perAttemptMs: 20,
            retryDelayBoundsMs: [{ max: 5 }],
            deadlineMs: 50,
          }),
        ],
        [
          policy('head1', {
            totalAttempts: 3,
            perAttemptMs: 22,
            retryDelayBoundsMs: [{ max: 5 }, { max: 5 }],
            deadlineMs: 70,
          }),
        ],
      ),
    });
    expect(result.crossings).toHaveLength(1);
    expect(result.crossings[0]).toMatchObject({
      policyId: 'charge',
      before: {
        status: 'fits',
        worstCaseMs: 45,
        deadlineMs: 50,
        source: { revision: 'base1', line: 8 },
      },
      after: {
        status: 'exceeds',
        worstCaseMs: 76,
        deadlineMs: 70,
        source: { revision: 'head1', line: 8 },
      },
    });
    expect(result.existingOverruns).toEqual([]);
    expect(result.unassessable).toEqual([]);
  });

  it('uses the shared envelope assessment for equality, zero backoff, and overflow', () => {
    expect(assessRetryTimeEnvelopes([policy('base1', { deadlineMs: 45 })]).checks[0]?.status).toBe(
      'fits',
    );
    const equalityAndZeroDelay = assessRetryTimeEnvelopeCrossings(
      snapshots(
        [
          policy('base1', {
            totalAttempts: 1,
            perAttemptMs: 20,
            retryDelayBoundsMs: [],
            deadlineMs: 20,
          }),
        ],
        [
          policy('head1', {
            totalAttempts: 2,
            perAttemptMs: 10,
            retryDelayBoundsMs: [{ max: 0 }],
            deadlineMs: 20,
          }),
        ],
      ),
    );
    expect(equalityAndZeroDelay.crossings).toEqual([]);
    const result = assessRetryTimeEnvelopeCrossings({
      ...snapshots(
        [
          policy('base1', {
            totalAttempts: 1,
            perAttemptMs: 20,
            retryDelayBoundsMs: [],
            deadlineMs: 20,
          }),
        ],
        [
          policy('head1', {
            totalAttempts: 2,
            perAttemptMs: Number.MAX_SAFE_INTEGER,
            retryDelayBoundsMs: [{ max: 1 }],
            deadlineMs: 20,
          }),
        ],
      ),
    });
    expect(result.unassessable[0]?.after?.reason).toBe('unsafe-arithmetic');
  });

  it('sorts results independent of snapshot ordering and rejects duplicate policy keys', () => {
    const before = [policy('base1', { policyId: 'z' }), policy('base1', { policyId: 'a' })];
    const after = [
      policy('head1', { policyId: 'a', deadlineMs: 40 }),
      policy('head1', { policyId: 'z', deadlineMs: 40 }),
    ];
    const first = assessRetryTimeEnvelopeCrossings(snapshots(before, after));
    const second = assessRetryTimeEnvelopeCrossings(
      snapshots([...before].reverse(), [...after].reverse()),
    );
    expect(first).toEqual(second);
    expect(first.crossings.map((entry) => entry.policyId)).toEqual(['a', 'z']);
    expect(() =>
      assessRetryTimeEnvelopeCrossings(snapshots([policy('base1'), policy('base1')])),
    ).toThrow('invalid normalized input');
  });

  it('keeps existing overruns and missing or inconsistent bounds unassessable', () => {
    const result = assessRetryTimeEnvelopeCrossings(
      snapshots(
        [
          policy('base1', { deadlineMs: 40 }),
          policy('base1', { policyId: 'missing', retryDelayBoundsMs: undefined }),
        ],
        [
          policy('head1', { deadlineMs: 40 }),
          policy('head1', {
            policyId: 'missing',
            totalAttempts: 3,
            retryDelayBoundsMs: [{ max: 5 }],
          }),
        ],
      ),
    );
    expect(result.existingOverruns[0]?.policyId).toBe('charge');
    expect(result.unassessable[0]).toMatchObject({
      policyId: 'missing',
      before: { reason: 'missing-evidence' },
      after: { reason: 'inconsistent-attempt-count' },
    });
  });

  it('rejects cross-repository snapshots and preserves moved source locations', () => {
    const base = {
      repository: 'acme.payments',
      revision: 'base1',
      complete: true,
      policies: [policy('base1')],
    };
    const head = {
      repository: 'acme.other',
      revision: 'head1',
      complete: true,
      policies: [
        policy('head1', {
          source: { repository: 'acme.other', revision: 'head1', path: 'src/charge.ts', line: 8 },
        }),
      ],
    };
    expect(() => assessRetryTimeEnvelopeCrossings({ before: base, after: head })).toThrow(
      'invalid normalized input',
    );
    const stable = assessRetryTimeEnvelopeCrossings(
      snapshots(
        [
          policy('base1', {
            source: {
              repository: 'acme.payments',
              revision: 'base1',
              path: 'src/old-charge.ts',
              line: 4,
            },
          }),
        ],
        [
          policy('head1', {
            deadlineMs: 40,
            source: {
              repository: 'acme.payments',
              revision: 'head1',
              path: 'src/charge.ts',
              line: 18,
            },
          }),
        ],
      ),
    );
    expect(stable.crossings[0]).toMatchObject({
      before: { source: { revision: 'base1', path: 'src/old-charge.ts', line: 4 } },
      after: { source: { revision: 'head1', path: 'src/charge.ts', line: 18 } },
    });
  });
});
