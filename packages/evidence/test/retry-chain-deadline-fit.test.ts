import { describe, expect, it } from 'vitest';
import {
  assessRetryChainDeadlineFits,
  RETRY_CHAIN_DEADLINE_FIT_VERSION,
  type RetryChainDeadlinePair,
} from '../src/retry-chain-deadline-fit.js';

const parentSource = {
  repository: 'org-service',
  revision: 'rev-1',
  path: 'src/parent.ts',
  line: 10,
};

const childSource = {
  repository: 'org-service',
  revision: 'rev-1',
  path: 'src/child.ts',
  line: 25,
};

function makePair(overrides?: {
  parent?: Partial<RetryChainDeadlinePair['parent']>;
  child?: Partial<RetryChainDeadlinePair['child']>;
}): RetryChainDeadlinePair {
  return {
    parent: {
      callId: 'checkout',
      childCallId: 'charge-card',
      source: parentSource,
      totalAttempts: 1,
      perAttemptMs: 100,
      retryDelayBoundsMs: [],
      ...overrides?.parent,
    },
    child: {
      callId: 'charge-card',
      source: childSource,
      totalAttempts: 3,
      perAttemptMs: 20,
      retryDelayBoundsMs: [{ max: 5 }, { max: 7 }],
      deadlineMs: 80,
      ...overrides?.child,
    },
  };
}

describe('retry chain deadline fit', () => {
  it('distinguishes fits with headroom from exact fit', () => {
    const result = assessRetryChainDeadlineFits([
      makePair({ parent: { perAttemptMs: 80 } }),
      makePair({ parent: { perAttemptMs: 72 } }),
    ]);

    expect(result.validatorVersion).toBe(RETRY_CHAIN_DEADLINE_FIT_VERSION);
    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      parentCallId: 'checkout',
      childCallId: 'charge-card',
      worstCaseChildMs: 72,
      parentAttemptWindowMs: 80,
      remainingMs: 8,
      excessMs: 0,
      childEnvelope: { status: 'fits', worstCaseMs: 72, deadlineMs: 80, excessMs: 0 },
      parentWindowEnvelope: { status: 'fits', worstCaseMs: 72, deadlineMs: 80, excessMs: 0 },
      repeatedParentAttempts: false,
      parentAttemptCount: 1,
      maxTotalChildAttempts: '3',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_CHAIN_DEADLINE_FIT_VERSION,
    });
    expect(result.checks[0]?.firstExceedingAttempt).toBeUndefined();

    expect(result.checks[1]).toMatchObject({
      status: 'exact-fit',
      worstCaseChildMs: 72,
      parentAttemptWindowMs: 72,
      remainingMs: 0,
      excessMs: 0,
      evidenceLevel: 'static_tool',
    });
    expect(result.checks[1]?.firstExceedingAttempt).toBeUndefined();
  });

  it('reports a delay that consumes the exact remainder before the next attempt', () => {
    const result = assessRetryChainDeadlineFits([
      makePair({
        parent: { perAttemptMs: 50 },
        child: {
          totalAttempts: 3,
          perAttemptMs: 20,
          retryDelayBoundsMs: [{ max: 30 }, { max: 5 }],
          deadlineMs: 100,
        },
      }),
    ]);

    expect(result.checks[0]).toMatchObject({
      status: 'exceeds',
      worstCaseChildMs: 95,
      parentAttemptWindowMs: 50,
      excessMs: 45,
      firstExceedingAttempt: {
        attemptNumber: 2,
        phase: 'start',
        delayMs: 30,
        startMs: 50,
        finishMs: 70,
        remainingBeforeStartMs: 0,
        delayConsumedRemainder: true,
        excessMs: 20,
      },
    });
  });

  it('reports a delay that pushes the next attempt start past the parent window', () => {
    const result = assessRetryChainDeadlineFits([
      makePair({
        parent: { perAttemptMs: 45 },
        child: {
          totalAttempts: 2,
          perAttemptMs: 20,
          retryDelayBoundsMs: [{ max: 30 }],
          deadlineMs: 100,
        },
      }),
    ]);

    expect(result.checks[0]).toMatchObject({
      status: 'exceeds',
      worstCaseChildMs: 70,
      parentAttemptWindowMs: 45,
      excessMs: 25,
      firstExceedingAttempt: {
        attemptNumber: 2,
        phase: 'start',
        delayMs: 30,
        startMs: 50,
        finishMs: 70,
        remainingBeforeStartMs: 0,
        delayConsumedRemainder: true,
        excessMs: 25,
      },
    });
  });

  it('detects a locally valid child that overruns its parent during execution', () => {
    const result = assessRetryChainDeadlineFits([
      makePair({
        parent: { perAttemptMs: 50 },
        child: {
          totalAttempts: 3,
          perAttemptMs: 20,
          retryDelayBoundsMs: [{ max: 5 }, { max: 2 }],
          deadlineMs: 67,
        },
      }),
    ]);

    const check = result.checks[0]!;
    expect(check.childEnvelope).toMatchObject({
      status: 'fits',
      worstCaseMs: 67,
      deadlineMs: 67,
      excessMs: 0,
    });
    expect(check.parentWindowEnvelope).toMatchObject({
      status: 'exceeds',
      worstCaseMs: 67,
      deadlineMs: 50,
      excessMs: 17,
    });
    expect(check).toMatchObject({
      status: 'exceeds',
      firstExceedingAttempt: {
        attemptNumber: 3,
        phase: 'finish',
        delayMs: 2,
        startMs: 47,
        finishMs: 67,
        remainingBeforeStartMs: 3,
        delayConsumedRemainder: false,
        excessMs: 17,
      },
    });
  });

  it('detects a first attempt exceeding the parent window before any retry delay', () => {
    const result = assessRetryChainDeadlineFits([
      makePair({
        parent: { perAttemptMs: 15 },
        child: {
          totalAttempts: 2,
          perAttemptMs: 20,
          retryDelayBoundsMs: [{ max: 5 }],
          deadlineMs: 50,
        },
      }),
    ]);

    expect(result.checks[0]).toMatchObject({
      status: 'exceeds',
      firstExceedingAttempt: {
        attemptNumber: 1,
        phase: 'finish',
        startMs: 0,
        finishMs: 20,
        remainingBeforeStartMs: 15,
        delayConsumedRemainder: false,
        excessMs: 5,
      },
    });
  });

  it('reports repeated parent attempts without conflating them with the single-attempt window', () => {
    const result = assessRetryChainDeadlineFits([
      makePair({
        parent: {
          totalAttempts: 3,
          perAttemptMs: 60,
          retryDelayBoundsMs: [{ max: 10 }, { max: 20 }],
          deadlineMs: 210,
        },
        child: {
          totalAttempts: 2,
          perAttemptMs: 20,
          retryDelayBoundsMs: [{ max: 10 }],
          deadlineMs: 50,
        },
      }),
    ]);

    expect(result.checks[0]).toMatchObject({
      status: 'fits',
      worstCaseChildMs: 50,
      parentAttemptWindowMs: 60,
      remainingMs: 10,
      excessMs: 0,
      repeatedParentAttempts: true,
      parentAttemptCount: 3,
      maxTotalChildAttempts: '6',
      parentEnvelope: {
        status: 'fits',
        worstCaseMs: 210,
        deadlineMs: 210,
        excessMs: 0,
      },
    });
  });

  it('handles zero-duration child attempts cleanly', () => {
    const result = assessRetryChainDeadlineFits([
      makePair({
        parent: { perAttemptMs: 10 },
        child: {
          totalAttempts: 2,
          perAttemptMs: 0,
          retryDelayBoundsMs: [{ max: 10 }],
          deadlineMs: 10,
        },
      }),
    ]);

    expect(result.checks[0]).toMatchObject({
      status: 'exact-fit',
      worstCaseChildMs: 10,
      parentAttemptWindowMs: 10,
      remainingMs: 0,
      excessMs: 0,
    });
  });

  it('rejects mismatched call identities and mismatched repository or revision identities', () => {
    const [wrongCall, wrongRepo, wrongRev] = assessRetryChainDeadlineFits([
      makePair({ parent: { childCallId: 'refund-card' } }),
      makePair({
        child: { source: { ...childSource, repository: 'org-other-service' } },
      }),
      makePair({
        child: { source: { ...childSource, revision: 'rev-2' } },
      }),
    ]).checks;

    expect(wrongCall).toMatchObject({
      status: 'unknown',
      reason: 'mismatched-call-identity',
      evidenceLevel: 'static_tool',
    });
    expect(wrongRepo).toMatchObject({
      status: 'unknown',
      reason: 'mismatched-identity',
      evidenceLevel: 'static_tool',
    });
    expect(wrongRev).toMatchObject({
      status: 'unknown',
      reason: 'mismatched-identity',
      evidenceLevel: 'static_tool',
    });
  });

  it('returns unknown for missing evidence and inconsistent attempt counts', () => {
    const base = makePair();
    const { perAttemptMs: _p, ...parentNoTimeout } = base.parent;
    const { childCallId: _c, ...parentNoChildCall } = base.parent;
    const { source: _s, ...childNoSource } = base.child;
    const checks = assessRetryChainDeadlineFits([
      { ...base, parent: parentNoTimeout },
      { ...base, parent: parentNoChildCall },
      { ...base, child: childNoSource },
      makePair({ child: { retryDelayBoundsMs: [{ max: 5 }] } }),
      makePair({ child: { totalAttempts: 1, retryDelayBoundsMs: [{ max: 5 }] } }),
      makePair({ parent: { totalAttempts: 2, retryDelayBoundsMs: [] } }),
    ]).checks;

    expect(checks[0]).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(checks[1]).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(checks[2]).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(checks[3]).toMatchObject({ status: 'unknown', reason: 'inconsistent-attempt-count' });
    expect(checks[4]).toMatchObject({ status: 'unknown', reason: 'inconsistent-attempt-count' });
    expect(checks[5]).toMatchObject({ status: 'unknown', reason: 'inconsistent-attempt-count' });
  });

  it('marks unsafe arithmetic unknown and does not throw on overflow', () => {
    const [overflowInChild, overflowInDelay] = assessRetryChainDeadlineFits([
      makePair({
        parent: { perAttemptMs: Number.MAX_SAFE_INTEGER },
        child: {
          totalAttempts: 2,
          perAttemptMs: Number.MAX_SAFE_INTEGER,
          retryDelayBoundsMs: [{ max: 1 }],
        },
      }),
      makePair({
        parent: { perAttemptMs: 100 },
        child: {
          totalAttempts: 2,
          perAttemptMs: 10,
          retryDelayBoundsMs: [{ max: Number.MAX_SAFE_INTEGER }],
        },
      }),
    ]).checks;

    expect(overflowInChild).toMatchObject({
      status: 'unknown',
      reason: 'unsafe-arithmetic',
      evidenceLevel: 'static_tool',
    });
    expect(overflowInDelay).toMatchObject({
      status: 'unknown',
      reason: 'unsafe-arithmetic',
      evidenceLevel: 'static_tool',
    });
  });

  it('bounds input size and throws on malformed shapes without leaking extra fields', () => {
    expect(() =>
      assessRetryChainDeadlineFits(Array(1001).fill(makePair()) as RetryChainDeadlinePair[]),
    ).toThrow('invalid normalized input');

    const sparse = new Array<RetryChainDeadlinePair>(1);
    expect(() => assessRetryChainDeadlineFits(sparse)).toThrow('invalid normalized input');

    const pair = makePair({
      parent: {
        source: { ...parentSource, extra: 'secret' } as unknown as typeof parentSource,
      },
    });
    const check = assessRetryChainDeadlineFits([pair]).checks[0]!;
    expect(check.parentSource).toEqual(parentSource);
    expect('extra' in (check.parentSource ?? {})).toBe(false);
  });

  it('produces deterministic output across repeated calls', () => {
    const input = [
      makePair({ parent: { perAttemptMs: 50 } }),
      makePair({ parent: { perAttemptMs: 52 } }),
      makePair({ parent: { perAttemptMs: 60 } }),
    ];
    const first = assessRetryChainDeadlineFits(input);
    const second = assessRetryChainDeadlineFits(input);
    expect(first).toEqual(second);
  });
});
