import { describe, expect, it } from 'vitest';
import {
  compareRetryBackoffCapReachability,
  evaluateRetryBackoffCapReachability,
  RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
  type RetryBackoffCapPolicy,
} from '../src/retry-backoff-cap-reachability.js';

const beforeSource = { repository: 'repo', revision: 'base123', path: 'src/retry.ts', line: 10 };
const afterSource = { repository: 'repo', revision: 'head123', path: 'src/retry.ts', line: 14 };

const basePolicy: RetryBackoffCapPolicy = {
  identity: 'payment-submit',
  source: beforeSource,
  defaultsResolved: true,
  strategy: 'exponential',
  unit: 'ms',
  maxAttempts: 5,
  initialDelay: 100,
  multiplier: 2,
  maxDelay: 800,
  jitter: 'none',
};

const updated = (changes: Partial<RetryBackoffCapPolicy> = {}): RetryBackoffCapPolicy => ({
  ...basePolicy,
  source: afterSource,
  ...changes,
});

const compare = (
  before: unknown[] = [basePolicy],
  after: unknown[] = [updated()],
  beforeComplete = true,
  afterComplete = true,
) =>
  compareRetryBackoffCapReachability({
    before: { complete: beforeComplete, policies: before as RetryBackoffCapPolicy[] },
    after: { complete: afterComplete, policies: after as RetryBackoffCapPolicy[] },
  });

describe('evaluateRetryBackoffCapReachability', () => {
  it('reaches the cap on exact equality at the final retry (counting the initial call)', () => {
    // Attempts: 1 (initial), 2 (retry 1: 100), 3 (retry 2: 200), 4 (retry 3: 400)
    const result = evaluateRetryBackoffCapReachability({
      ...basePolicy,
      maxAttempts: 4,
      initialDelay: 100,
      multiplier: 2,
      maxDelay: 400,
    });
    expect(result).toEqual({
      status: 'reachable',
      firstCappedRetryIndex: 3,
      lastActualDelay: 400,
      retryCount: 3,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('reports unreachable when the final retry is strictly below the cap', () => {
    // Attempts: 1 (initial), 2 (retry 1: 100), 3 (retry 2: 200)
    const result = evaluateRetryBackoffCapReachability({
      ...basePolicy,
      maxAttempts: 3,
      initialDelay: 100,
      multiplier: 2,
      maxDelay: 400,
    });
    expect(result).toEqual({
      status: 'unreachable',
      reason: 'insufficient-attempts',
      lastActualDelay: 200,
      retryCount: 2,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('handles an immediately capped schedule', () => {
    const result = evaluateRetryBackoffCapReachability({
      ...basePolicy,
      maxAttempts: 2,
      initialDelay: 500,
      multiplier: 2,
      maxDelay: 500,
    });
    expect(result).toEqual({
      status: 'reachable',
      firstCappedRetryIndex: 1,
      lastActualDelay: 500,
      retryCount: 1,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('handles multiplier one both below and at the cap', () => {
    expect(
      evaluateRetryBackoffCapReachability({
        ...basePolicy,
        maxAttempts: Number.MAX_SAFE_INTEGER,
        initialDelay: 100,
        multiplier: 1,
        maxDelay: 800,
      }),
    ).toEqual({
      status: 'unreachable',
      reason: 'constant-below-cap',
      lastActualDelay: 100,
      retryCount: Number.MAX_SAFE_INTEGER - 1,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });

    expect(
      evaluateRetryBackoffCapReachability({
        ...basePolicy,
        maxAttempts: 2,
        initialDelay: 800,
        multiplier: 1,
        maxDelay: 800,
      }),
    ).toEqual({
      status: 'reachable',
      firstCappedRetryIndex: 1,
      lastActualDelay: 800,
      retryCount: 1,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('handles no retries (maxAttempts === 1)', () => {
    expect(
      evaluateRetryBackoffCapReachability({
        ...basePolicy,
        maxAttempts: 1,
      }),
    ).toEqual({
      status: 'no-retries',
      retryCount: 0,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('handles very large attempt limits with bounded saturating arithmetic', () => {
    const reached = evaluateRetryBackoffCapReachability({
      ...basePolicy,
      maxAttempts: Number.MAX_SAFE_INTEGER,
      initialDelay: 1,
      multiplier: 2,
      maxDelay: Number.MAX_SAFE_INTEGER,
    });
    expect(reached).toEqual({
      status: 'reachable',
      firstCappedRetryIndex: 54,
      lastActualDelay: Number.MAX_SAFE_INTEGER,
      retryCount: Number.MAX_SAFE_INTEGER - 1,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });

    const zeroInitial = evaluateRetryBackoffCapReachability({
      ...basePolicy,
      maxAttempts: Number.MAX_SAFE_INTEGER,
      initialDelay: 0,
      multiplier: 2,
      maxDelay: 1000,
    });
    expect(zeroInitial).toEqual({
      status: 'unreachable',
      reason: 'zero-initial-delay',
      lastActualDelay: 0,
      retryCount: Number.MAX_SAFE_INTEGER - 1,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('handles fractional multipliers accurately', () => {
    // 100 -> 150 -> 225 (exact hit on retry 3)
    expect(
      evaluateRetryBackoffCapReachability({
        ...basePolicy,
        maxAttempts: 4,
        initialDelay: 100,
        multiplier: 1.5,
        maxDelay: 225,
      }),
    ).toEqual({
      status: 'reachable',
      firstCappedRetryIndex: 3,
      lastActualDelay: 225,
      retryCount: 3,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });

    // 100 -> 150 -> 225 (below cap 226)
    expect(
      evaluateRetryBackoffCapReachability({
        ...basePolicy,
        maxAttempts: 4,
        initialDelay: 100,
        multiplier: 1.5,
        maxDelay: 226,
      }),
    ).toEqual({
      status: 'unreachable',
      reason: 'insufficient-attempts',
      lastActualDelay: 225,
      retryCount: 3,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('reports indeterminate jitter as inconclusive', () => {
    for (const jitter of ['full', 'equal', 'decorrelated', 'custom', 'unknown'] as const) {
      expect(
        evaluateRetryBackoffCapReachability({
          ...basePolicy,
          jitter,
        }),
      ).toEqual({
        status: 'inconclusive',
        reason: 'indeterminate-jitter',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
      });
    }
  });

  it('returns inconclusive when computation step bound would be exceeded', () => {
    expect(
      evaluateRetryBackoffCapReachability({
        ...basePolicy,
        maxAttempts: 100_000,
        initialDelay: 1,
        multiplier: 1.0001,
        maxDelay: 1_000_000_000,
      }),
    ).toEqual({
      status: 'inconclusive',
      reason: 'computation-limit',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  });

  it('marks incomplete or invalid policies inconclusive', () => {
    expect(
      evaluateRetryBackoffCapReachability({ ...basePolicy, defaultsResolved: false }).status,
    ).toBe('inconclusive');
    expect(evaluateRetryBackoffCapReachability({ ...basePolicy, strategy: 'linear' })).toEqual({
      status: 'inconclusive',
      reason: 'incomparable-strategy',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
    for (const invalid of [
      { maxAttempts: 0 },
      { maxAttempts: 2.5 },
      { initialDelay: -1 },
      { maxDelay: -1 },
      { initialDelay: 900, maxDelay: 800 },
      { multiplier: 0 },
      { multiplier: 0.5 },
      { multiplier: Number.NaN },
      { multiplier: Number.POSITIVE_INFINITY },
    ]) {
      expect(evaluateRetryBackoffCapReachability({ ...basePolicy, ...invalid })).toEqual({
        status: 'inconclusive',
        reason: 'invalid-range',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
      });
    }
  });
});

describe('compareRetryBackoffCapReachability', () => {
  it('flags a policy change that makes a formerly effective cap unreachable', () => {
    // Before: 100 -> 200 -> 400 -> 800 (firstCappedRetryIndex: 4, lastActualDelay: 800)
    // After:  maxAttempts reduced to 3 -> 100 -> 200 (unreachable, lastActualDelay: 200)
    const result = compare([basePolicy], [updated({ maxAttempts: 3 })]);
    expect(result).toEqual({
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'cap-became-unreachable',
          identity: basePolicy.identity,
          unit: 'ms',
          beforeFirstCappedRetryIndex: 4,
          beforeLastActualDelay: 800,
          afterLastActualDelay: 200,
          beforeMaxAttempts: 5,
          afterMaxAttempts: 3,
          beforeMaxDelay: 800,
          afterMaxDelay: 800,
          afterStatus: 'unreachable',
          beforeSource,
          afterSource,
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
        },
      ],
    });
  });

  it('flags raising maxDelay past what available retries can reach', () => {
    const result = compare([basePolicy], [updated({ maxDelay: 1600 })]);
    expect(result.diagnostics).toMatchObject([
      {
        code: 'cap-became-unreachable',
        identity: basePolicy.identity,
        beforeFirstCappedRetryIndex: 4,
        beforeLastActualDelay: 800,
        afterLastActualDelay: 800,
        beforeMaxDelay: 800,
        afterMaxDelay: 1600,
        afterStatus: 'unreachable',
        beforeSource,
        afterSource,
      },
    ]);
  });

  it('flags disabling retries on a policy that previously reached its cap', () => {
    const result = compare([basePolicy], [updated({ maxAttempts: 1 })]);
    expect(result.diagnostics).toEqual([
      {
        code: 'cap-became-unreachable',
        identity: basePolicy.identity,
        unit: 'ms',
        beforeFirstCappedRetryIndex: 4,
        beforeLastActualDelay: 800,
        beforeMaxAttempts: 5,
        afterMaxAttempts: 1,
        beforeMaxDelay: 800,
        afterMaxDelay: 800,
        afterStatus: 'no-retries',
        beforeSource,
        afterSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
      },
    ]);
  });

  it('does not flag schedules that remain reachable or were already unreachable', () => {
    expect(compare([basePolicy], [updated({ maxAttempts: 6 })]).diagnostics).toEqual([]);
    expect(
      compare([basePolicy], [updated({ maxAttempts: 4, initialDelay: 200 })]).diagnostics,
    ).toEqual([]);
    expect(
      compare([{ ...basePolicy, maxAttempts: 3 }], [updated({ maxAttempts: 2 })]).diagnostics,
    ).toEqual([]);
  });

  it('reports incomplete inventories, missing policies, ambiguous identities, and unit changes', () => {
    expect(compare([basePolicy], [updated({ maxAttempts: 3 })], false).diagnostics).toMatchObject([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
    expect(compare([basePolicy], []).diagnostics).toMatchObject([
      { code: 'inconclusive', identity: basePolicy.identity, reason: 'missing-policy' },
    ]);
    expect(
      compare([basePolicy, { ...basePolicy, source: { ...beforeSource, line: 11 } }]).diagnostics,
    ).toEqual([
      {
        code: 'inconclusive',
        reason: 'ambiguous-identity',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
      },
    ]);
    expect(compare([basePolicy], [updated({ unit: 'seconds' })]).diagnostics).toMatchObject([
      { code: 'inconclusive', identity: basePolicy.identity, reason: 'incomparable-strategy' },
    ]);
  });

  it('produces deterministic sorted diagnostics and never mutates input', () => {
    const zeta: RetryBackoffCapPolicy = { ...basePolicy, identity: 'zeta-job' };
    const alpha: RetryBackoffCapPolicy = { ...basePolicy, identity: 'alpha-job' };
    const input = {
      before: { complete: true, policies: [zeta, alpha] },
      after: {
        complete: true,
        policies: [
          { ...alpha, source: afterSource, maxAttempts: 3 },
          { ...zeta, source: afterSource, maxAttempts: 2 },
        ],
      },
    };
    const snapshot = structuredClone(input);
    const first = compareRetryBackoffCapReachability(input);
    const second = compareRetryBackoffCapReachability(input);
    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => ('identity' in d ? d.identity : ''))).toEqual([
      'alpha-job',
      'zeta-job',
    ]);
    expect(input).toEqual(snapshot);
  });

  it('rejects malformed sources, invalid shapes, and oversized inventories', () => {
    expect(() =>
      compare([basePolicy], [updated({ source: { ...afterSource, path: '../secret' } })]),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare([basePolicy], [updated({ source: { ...afterSource, path: '/abs/path.ts' } })]),
    ).toThrow('invalid normalized input');
    expect(() => compare([basePolicy], [updated({ source: { ...afterSource, line: 0 } })])).toThrow(
      'invalid normalized input',
    );
    expect(() => compare(Array(1001).fill(basePolicy))).toThrow('invalid normalized input');
    expect(() =>
      compareRetryBackoffCapReachability(
        null as unknown as Parameters<typeof compareRetryBackoffCapReachability>[0],
      ),
    ).toThrow('invalid normalized input');
    expect(() => compare([basePolicy], [updated({ jitter: 'bogus' as never })])).toThrow(
      'invalid normalized input',
    );
  });
});
