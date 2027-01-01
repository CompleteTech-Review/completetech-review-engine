import { describe, expect, it } from 'vitest';
import { decideStageRetryWakeup, type StageRetryWakeupInput } from '../src/stage-retry-wakeup.js';
import type { ConfirmedProviderFailure, ProviderBreakerInput } from '../src/provider-breaker.js';

const pin = { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' };
const scope = { tenantId: 'tenant-a', providerRevision: 'provider-revision-7' };
const threshold = 3;
const deadlineMs = 500;

function failure(attemptId: string, sequence: number): ConfirmedProviderFailure {
  return { attemptId, ...scope, sequence };
}

function breaker(failures: ConfirmedProviderFailure[]): ProviderBreakerInput {
  return { ...scope, threshold, failures };
}

function makeInput(
  nowMs: number,
  currentFailures: ConfirmedProviderFailure[],
  currentAttempts = 1,
): StageRetryWakeupInput {
  const checkpoint = {
    pin: { ...pin },
    attempts: 1,
    failure: { kind: 'rate_limited' as const, retryDelayMs: 50 },
  };
  return {
    recorded: {
      retry: {
        pin: { ...pin },
        checkpoint,
        maxAttempts: 4,
        deadlineMs,
        nowMs: 100,
      },
      breaker: breaker([failure('attempt-1', 1)]),
    },
    pin: { ...pin },
    expectedAttempt: 2,
    providerScope: { ...scope },
    currentCheckpoint: { ...checkpoint, attempts: currentAttempts },
    currentBreaker: breaker(currentFailures),
    cancelled: false,
    nowMs,
  };
}

const dispatch = {
  kind: 'dispatch',
  pin,
  providerScope: scope,
  nextAttempt: 2,
  nextEligibleAtMs: 150,
};

describe('retry replay across provider breaker window rollovers', () => {
  it('keeps the rate-limit boundary fixed through repeated open polls and dispatches after closure', () => {
    const initialWindow = [failure('attempt-1', 1)];
    const openedWindow = [
      ...initialWindow,
      failure('attempt-2', 2),
      failure('attempt-3', 3),
      failure('attempt-3', 3),
    ];

    expect(decideStageRetryWakeup(makeInput(149, initialWindow))).toEqual({
      kind: 'not_due',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
    expect(decideStageRetryWakeup(makeInput(150, initialWindow))).toEqual(dispatch);
    expect(decideStageRetryWakeup(makeInput(150, openedWindow))).toEqual({ kind: 'breaker_open' });
    expect(decideStageRetryWakeup(makeInput(225, openedWindow))).toEqual({ kind: 'breaker_open' });
    expect(decideStageRetryWakeup(makeInput(300, openedWindow))).toEqual({ kind: 'breaker_open' });

    // The caller's later window has rolled forward and contains only one distinct failure.
    expect(decideStageRetryWakeup(makeInput(400, [failure('attempt-4', 4)]))).toEqual(dispatch);
  });

  it('exhausts when the breaker closes at or after the unchanged stage deadline', () => {
    const closedWindow = [failure('attempt-4', 4)];
    expect(decideStageRetryWakeup(makeInput(deadlineMs - 1, closedWindow))).toEqual(dispatch);
    expect(decideStageRetryWakeup(makeInput(deadlineMs, closedWindow))).toEqual({
      kind: 'exhausted',
      reason: 'deadline',
    });
    expect(decideStageRetryWakeup(makeInput(deadlineMs + 1, closedWindow))).toEqual({
      kind: 'exhausted',
      reason: 'deadline',
    });
  });

  it('uses an advanced checkpoint to suppress redispatch after a successful wakeup decision', () => {
    const advanced = makeInput(400, [failure('attempt-4', 4)], 2);
    expect(decideStageRetryWakeup(advanced)).toEqual({
      kind: 'already_advanced',
      expectedAttempt: 2,
      currentAttempts: 2,
    });
  });

  it('deduplicates identical failure identities and rejects conflicting or unrelated evidence', () => {
    expect(
      decideStageRetryWakeup(
        makeInput(150, [failure('attempt-1', 1), failure('attempt-1', 1), failure('attempt-2', 2)]),
      ),
    ).toEqual(dispatch);

    expect(() =>
      decideStageRetryWakeup(
        makeInput(150, [failure('attempt-1', 1), failure('attempt-2', 2), failure('attempt-1', 3)]),
      ),
    ).toThrow('Conflicting provider failure evidence');

    expect(() =>
      decideStageRetryWakeup(
        makeInput(150, [
          failure('attempt-1', 1),
          {
            attemptId: 'other-provider',
            tenantId: scope.tenantId,
            providerRevision: 'provider-revision-8',
            sequence: 2,
          },
        ]),
      ),
    ).toThrow('Invalid provider failure evidence');

    const unrelatedRevision = makeInput(150, [failure('attempt-1', 1)]);
    unrelatedRevision.currentBreaker.providerRevision = 'provider-revision-8';
    expect(() => decideStageRetryWakeup(unrelatedRevision)).toThrow(
      'Stage retry wakeup provider scope mismatch',
    );
  });
});
