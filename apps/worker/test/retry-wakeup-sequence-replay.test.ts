import { describe, expect, it } from 'vitest';
import {
  decideProviderBreakerRetry,
  type ConfirmedProviderFailure,
  type ProviderBreakerInput,
  type ProviderBreakerRetryDecision,
  type ProviderBreakerRetryInput,
} from '../src/provider-breaker.js';
import {
  decideStageRetry,
  type StageFailure,
  type StagePin,
  type StageRetryDecision,
  type StageRetryInput,
} from '../src/stage-retry-policy.js';
import {
  decideStageRetryWakeup,
  type StageRetryWakeupCheckpoint,
  type StageRetryWakeupDecision,
  type StageRetryWakeupScope,
} from '../src/stage-retry-wakeup.js';

/**
 * Explicit test fixture limits only. Production retry ceilings, deadlines,
 * and circuit-breaker thresholds require owner approval and are not chosen here.
 */
interface FixturePolicy {
  pin: StagePin;
  scope: StageRetryWakeupScope;
  maxAttempts: number;
  deadlineMs: number;
  breakerThreshold: number;
}

type TerminalOutcome =
  | { kind: 'exhausted'; reason: 'attempts' | 'deadline' }
  | { kind: 'breaker_open' | 'permanent' | 'cancelled' | 'unknown_side_effect' };

type SequenceEvent =
  | {
      kind: 'failure';
      atMs: number;
      failure: StageFailure;
      confirmedProviderFailure?: boolean;
    }
  | {
      kind: 'wakeup';
      atMs: number;
      expectedAttempt: number;
      staleFromAttempt?: number;
      cancelled?: boolean;
      currentFailureOverride?: StageFailure;
      externalConfirmedFailures?: ConfirmedProviderFailure[];
    };

type TraceEntry =
  | {
      step: number;
      event: 'failure';
      atMs: number;
      attempt: number;
      failureKind: StageFailure['kind'];
      breakerFailures: number;
      retryDecision: StageRetryDecision;
      breakerDecision: ProviderBreakerRetryDecision;
      dispatchCount: number;
      terminal: TerminalOutcome | null;
    }
  | {
      step: number;
      event: 'wakeup';
      atMs: number;
      expectedAttempt: number;
      fromRecordedAttempt: number;
      cancelled: boolean;
      wakeupDecision: StageRetryWakeupDecision;
      dispatchCount: number;
      currentAttempts: number;
      terminal: TerminalOutcome | null;
    };

interface ReplayState {
  policy: FixturePolicy;
  checkpoint: StageRetryWakeupCheckpoint;
  breaker: ProviderBreakerInput;
  recorded: ProviderBreakerRetryInput | null;
  recordedByAttempt: Record<string, ProviderBreakerRetryInput>;
  nextSequence: number;
  dispatchCount: number;
  terminal: TerminalOutcome | null;
  trace: TraceEntry[];
}

function toTerminalOutcome(
  decision: ProviderBreakerRetryDecision | StageRetryWakeupDecision,
): TerminalOutcome | null {
  switch (decision.kind) {
    case 'exhausted':
      return { kind: 'exhausted', reason: decision.reason };
    case 'breaker_open':
    case 'permanent':
    case 'cancelled':
    case 'unknown_side_effect':
      return { kind: decision.kind };
    default:
      return null;
  }
}

function createInitialState(policy: FixturePolicy): ReplayState {
  return {
    policy,
    checkpoint: {
      pin: { ...policy.pin },
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: 0 },
    },
    breaker: {
      ...policy.scope,
      threshold: policy.breakerThreshold,
      failures: [],
    },
    recorded: null,
    recordedByAttempt: {},
    nextSequence: 1,
    dispatchCount: 1,
    terminal: null,
    trace: [],
  };
}

function runSequence(
  policy: FixturePolicy,
  events: SequenceEvent[],
  restartBetweenSteps: boolean,
): ReplayState {
  let state = createInitialState(policy);

  events.forEach((event, index) => {
    const step = index + 1;
    if (event.kind === 'failure') {
      if (state.terminal !== null) {
        throw new Error(`Unexpected failure after terminal state at step ${step}`);
      }

      const nextFailures = [...state.breaker.failures];
      let nextSequence = state.nextSequence;
      if (event.confirmedProviderFailure) {
        nextFailures.push({
          attemptId: `attempt-${state.checkpoint.attempts}`,
          ...state.policy.scope,
          sequence: nextSequence,
        });
        nextSequence += 1;
      }

      const checkpoint: StageRetryWakeupCheckpoint = {
        pin: { ...state.policy.pin },
        attempts: state.checkpoint.attempts,
        failure: event.failure,
      };
      const retryInput: StageRetryInput = {
        pin: { ...state.policy.pin },
        checkpoint,
        maxAttempts: state.policy.maxAttempts,
        deadlineMs: state.policy.deadlineMs,
        nowMs: event.atMs,
      };
      const breakerInput: ProviderBreakerInput = {
        ...state.policy.scope,
        threshold: state.policy.breakerThreshold,
        failures: nextFailures,
      };

      const retryDecision = decideStageRetry(retryInput);
      const breakerDecision = decideProviderBreakerRetry({
        retry: retryInput,
        breaker: breakerInput,
      });

      const recorded: ProviderBreakerRetryInput = {
        retry: retryInput,
        breaker: breakerInput,
      };
      const terminal = toTerminalOutcome(breakerDecision);

      state = {
        ...state,
        checkpoint,
        breaker: breakerInput,
        recorded,
        recordedByAttempt: {
          ...state.recordedByAttempt,
          [String(checkpoint.attempts)]: recorded,
        },
        nextSequence,
        terminal,
        trace: [
          ...state.trace,
          {
            step,
            event: 'failure',
            atMs: event.atMs,
            attempt: checkpoint.attempts,
            failureKind: event.failure.kind,
            breakerFailures: breakerInput.failures.length,
            retryDecision,
            breakerDecision,
            dispatchCount: state.dispatchCount,
            terminal,
          },
        ],
      };
    } else {
      const recorded =
        event.staleFromAttempt !== undefined
          ? state.recordedByAttempt[String(event.staleFromAttempt)]
          : state.recorded;
      if (!recorded) {
        throw new Error(`No recorded retry input available for wakeup at step ${step}`);
      }

      const nextFailures = event.externalConfirmedFailures
        ? [...state.breaker.failures, ...event.externalConfirmedFailures]
        : state.breaker.failures;
      const currentBreaker: ProviderBreakerInput = {
        ...state.policy.scope,
        threshold: state.policy.breakerThreshold,
        failures: nextFailures,
      };
      const currentCheckpoint: StageRetryWakeupCheckpoint = event.currentFailureOverride
        ? {
            pin: { ...state.checkpoint.pin },
            attempts: state.checkpoint.attempts,
            failure: event.currentFailureOverride,
          }
        : state.checkpoint;

      const wakeupDecision = decideStageRetryWakeup({
        recorded,
        pin: state.policy.pin,
        expectedAttempt: event.expectedAttempt,
        providerScope: state.policy.scope,
        currentCheckpoint,
        currentBreaker,
        cancelled: event.cancelled ?? false,
        nowMs: event.atMs,
      });

      let dispatchCount = state.dispatchCount;
      let nextCheckpoint = currentCheckpoint;
      let terminal = state.terminal;

      if (wakeupDecision.kind === 'dispatch') {
        if (terminal !== null) {
          throw new Error(`Wakeup dispatched after terminal state at step ${step}`);
        }
        dispatchCount += 1;
        if (dispatchCount > state.policy.maxAttempts) {
          throw new Error(`Dispatch count exceeded maxAttempts at step ${step}`);
        }
        nextCheckpoint = {
          pin: { ...state.policy.pin },
          attempts: wakeupDecision.nextAttempt,
          failure: currentCheckpoint.failure,
        };
      } else {
        const maybeTerminal = toTerminalOutcome(wakeupDecision);
        if (maybeTerminal !== null && terminal === null) {
          terminal = maybeTerminal;
        }
      }

      state = {
        ...state,
        checkpoint: nextCheckpoint,
        breaker: currentBreaker,
        nextSequence:
          nextFailures.length > 0
            ? Math.max(state.nextSequence, ...nextFailures.map((item) => item.sequence + 1))
            : state.nextSequence,
        dispatchCount,
        terminal,
        trace: [
          ...state.trace,
          {
            step,
            event: 'wakeup',
            atMs: event.atMs,
            expectedAttempt: event.expectedAttempt,
            fromRecordedAttempt: recorded.retry.checkpoint.attempts,
            cancelled: event.cancelled ?? false,
            wakeupDecision,
            dispatchCount,
            currentAttempts: nextCheckpoint.attempts,
            terminal,
          },
        ],
      };
    }

    if (restartBetweenSteps) {
      state = JSON.parse(JSON.stringify(state)) as ReplayState;
    }
  });

  return state;
}

const basePolicy: FixturePolicy = {
  pin: { workflowKey: 'review-dag', workflowVersion: 3, stageId: 'specialist-scan' },
  scope: { tenantId: 'tenant-fixture', providerRevision: 'provider-rev-fixture-1' },
  maxAttempts: 4,
  deadlineMs: 500,
  breakerThreshold: 3,
};

describe('retry and wakeup sequence replay', () => {
  it('matches uninterrupted and restarted traces across early wakeup, duplicate after progress, and rate-limit deadline exhaustion', () => {
    const events: SequenceEvent[] = [
      // Attempt 1 fails transiently at t=100; eligible at t=150.
      {
        kind: 'failure',
        atMs: 100,
        failure: { kind: 'transient', retryDelayMs: 50 },
        confirmedProviderFailure: true,
      },
      // Early wakeup at t=120 must return not_due without shifting eligibility.
      { kind: 'wakeup', atMs: 120, expectedAttempt: 2 },
      // Wakeup at t=150 dispatches attempt 2.
      { kind: 'wakeup', atMs: 150, expectedAttempt: 2 },
      // Duplicate wakeup from attempt 1 arrives after progress and must not redispatch.
      { kind: 'wakeup', atMs: 165, expectedAttempt: 2, staleFromAttempt: 1 },
      // Attempt 2 is rate-limited with delay 320 at t=180 (180 + 320 = 500 >= deadline 500).
      {
        kind: 'failure',
        atMs: 180,
        failure: { kind: 'rate_limited', retryDelayMs: 320 },
        confirmedProviderFailure: true,
      },
      // Late wakeup confirms terminal deadline exhaustion with no redispatch.
      { kind: 'wakeup', atMs: 500, expectedAttempt: 3 },
    ];

    const uninterrupted = runSequence(basePolicy, events, false);
    const restarted = runSequence(basePolicy, events, true);

    expect(restarted).toEqual(uninterrupted);
    expect(restarted.dispatchCount).toBe(2);
    expect(restarted.terminal).toEqual({ kind: 'exhausted', reason: 'deadline' });

    expect(restarted.trace[0]).toMatchObject({
      step: 1,
      event: 'failure',
      retryDecision: { kind: 'retry', nextEligibleAtMs: 150, nextAttempt: 2 },
      breakerDecision: { kind: 'retry', nextEligibleAtMs: 150, nextAttempt: 2 },
      dispatchCount: 1,
      terminal: null,
    });
    expect(restarted.trace[1]).toMatchObject({
      step: 2,
      event: 'wakeup',
      wakeupDecision: { kind: 'not_due', nextEligibleAtMs: 150, nextAttempt: 2 },
      dispatchCount: 1,
    });
    expect(restarted.trace[2]).toMatchObject({
      step: 3,
      event: 'wakeup',
      wakeupDecision: {
        kind: 'dispatch',
        pin: basePolicy.pin,
        providerScope: basePolicy.scope,
        nextAttempt: 2,
        nextEligibleAtMs: 150,
      },
      dispatchCount: 2,
      currentAttempts: 2,
    });
    expect(restarted.trace[3]).toMatchObject({
      step: 4,
      event: 'wakeup',
      fromRecordedAttempt: 1,
      wakeupDecision: { kind: 'already_advanced', expectedAttempt: 2, currentAttempts: 2 },
      dispatchCount: 2,
    });
    expect(restarted.trace[4]).toMatchObject({
      step: 5,
      event: 'failure',
      failureKind: 'rate_limited',
      retryDecision: { kind: 'exhausted', reason: 'deadline' },
      breakerDecision: { kind: 'exhausted', reason: 'deadline' },
      dispatchCount: 2,
      terminal: { kind: 'exhausted', reason: 'deadline' },
    });
    expect(restarted.trace[5]).toMatchObject({
      step: 6,
      event: 'wakeup',
      wakeupDecision: { kind: 'exhausted', reason: 'deadline' },
      dispatchCount: 2,
      terminal: { kind: 'exhausted', reason: 'deadline' },
    });
  });

  it('opens the breaker on repeated confirmed provider failures and never redispatches', () => {
    const policy: FixturePolicy = {
      ...basePolicy,
      maxAttempts: 5,
      deadlineMs: 1000,
      breakerThreshold: 3,
    };
    const events: SequenceEvent[] = [
      {
        kind: 'failure',
        atMs: 100,
        failure: { kind: 'transient', retryDelayMs: 40 },
        confirmedProviderFailure: true,
      },
      { kind: 'wakeup', atMs: 140, expectedAttempt: 2 },
      {
        kind: 'failure',
        atMs: 160,
        failure: { kind: 'rate_limited', retryDelayMs: 60 },
        confirmedProviderFailure: true,
      },
      { kind: 'wakeup', atMs: 220, expectedAttempt: 3 },
      {
        kind: 'failure',
        atMs: 240,
        failure: { kind: 'transient', retryDelayMs: 30 },
        confirmedProviderFailure: true,
      },
      { kind: 'wakeup', atMs: 270, expectedAttempt: 4 },
    ];

    const uninterrupted = runSequence(policy, events, false);
    const restarted = runSequence(policy, events, true);

    expect(restarted).toEqual(uninterrupted);
    expect(restarted.dispatchCount).toBe(3);
    expect(restarted.breaker.failures).toHaveLength(3);
    expect(restarted.terminal).toEqual({ kind: 'breaker_open' });
    expect(restarted.trace[4]).toMatchObject({
      step: 5,
      event: 'failure',
      breakerFailures: 3,
      retryDecision: { kind: 'retry', nextEligibleAtMs: 270, nextAttempt: 4 },
      breakerDecision: { kind: 'breaker_open' },
      terminal: { kind: 'breaker_open' },
    });
    expect(restarted.trace[5]).toMatchObject({
      step: 6,
      event: 'wakeup',
      wakeupDecision: { kind: 'breaker_open' },
      dispatchCount: 3,
      terminal: { kind: 'breaker_open' },
    });
  });

  it('stops retrying when cancelled while sleeping before eligibility', () => {
    const events: SequenceEvent[] = [
      {
        kind: 'failure',
        atMs: 100,
        failure: { kind: 'transient', retryDelayMs: 100 },
        confirmedProviderFailure: true,
      },
      { kind: 'wakeup', atMs: 130, expectedAttempt: 2 },
      { kind: 'wakeup', atMs: 160, expectedAttempt: 2, cancelled: true },
      // Even at the original eligible timestamp, cancellation blocks dispatch.
      { kind: 'wakeup', atMs: 200, expectedAttempt: 2, cancelled: true },
    ];

    const uninterrupted = runSequence(basePolicy, events, false);
    const restarted = runSequence(basePolicy, events, true);

    expect(restarted).toEqual(uninterrupted);
    expect(restarted.dispatchCount).toBe(1);
    expect(restarted.terminal).toEqual({ kind: 'cancelled' });
    expect(restarted.trace[1]).toMatchObject({
      step: 2,
      wakeupDecision: { kind: 'not_due', nextEligibleAtMs: 200, nextAttempt: 2 },
      dispatchCount: 1,
    });
    expect(restarted.trace[2]).toMatchObject({
      step: 3,
      wakeupDecision: { kind: 'cancelled' },
      dispatchCount: 1,
      terminal: { kind: 'cancelled' },
    });
    expect(restarted.trace[3]).toMatchObject({
      step: 4,
      wakeupDecision: { kind: 'cancelled' },
      dispatchCount: 1,
      terminal: { kind: 'cancelled' },
    });
  });

  it('never redispatches after an unknown side effect when recorded or observed on wakeup', () => {
    const recordedUnknownEvents: SequenceEvent[] = [
      {
        kind: 'failure',
        atMs: 100,
        failure: { kind: 'transient', retryDelayMs: 50 },
        confirmedProviderFailure: true,
      },
      { kind: 'wakeup', atMs: 150, expectedAttempt: 2 },
      {
        kind: 'failure',
        atMs: 170,
        failure: { kind: 'unknown_side_effect' },
      },
      { kind: 'wakeup', atMs: 220, expectedAttempt: 3 },
    ];

    const uninterruptedRecorded = runSequence(basePolicy, recordedUnknownEvents, false);
    const restartedRecorded = runSequence(basePolicy, recordedUnknownEvents, true);

    expect(restartedRecorded).toEqual(uninterruptedRecorded);
    expect(restartedRecorded.dispatchCount).toBe(2);
    expect(restartedRecorded.terminal).toEqual({ kind: 'unknown_side_effect' });
    expect(restartedRecorded.trace[2]).toMatchObject({
      step: 3,
      event: 'failure',
      retryDecision: { kind: 'unknown_side_effect' },
      breakerDecision: { kind: 'unknown_side_effect' },
      dispatchCount: 2,
      terminal: { kind: 'unknown_side_effect' },
    });
    expect(restartedRecorded.trace[3]).toMatchObject({
      step: 4,
      event: 'wakeup',
      wakeupDecision: { kind: 'unknown_side_effect' },
      dispatchCount: 2,
      terminal: { kind: 'unknown_side_effect' },
    });

    // Also confirm unknown_side_effect observed at wakeup overrides a pending retry.
    const wakeupUnknownEvents: SequenceEvent[] = [
      {
        kind: 'failure',
        atMs: 100,
        failure: { kind: 'transient', retryDelayMs: 50 },
        confirmedProviderFailure: true,
      },
      {
        kind: 'wakeup',
        atMs: 150,
        expectedAttempt: 2,
        currentFailureOverride: { kind: 'unknown_side_effect' },
      },
    ];

    const uninterruptedWakeup = runSequence(basePolicy, wakeupUnknownEvents, false);
    const restartedWakeup = runSequence(basePolicy, wakeupUnknownEvents, true);

    expect(restartedWakeup).toEqual(uninterruptedWakeup);
    expect(restartedWakeup.dispatchCount).toBe(1);
    expect(restartedWakeup.terminal).toEqual({ kind: 'unknown_side_effect' });
  });

  it('bounds dispatches when attempt ceiling is reached before deadline or breaker threshold', () => {
    const policy: FixturePolicy = {
      ...basePolicy,
      maxAttempts: 2,
      deadlineMs: 1000,
      breakerThreshold: 5,
    };
    const events: SequenceEvent[] = [
      {
        kind: 'failure',
        atMs: 100,
        failure: { kind: 'transient', retryDelayMs: 25 },
        confirmedProviderFailure: true,
      },
      { kind: 'wakeup', atMs: 125, expectedAttempt: 2 },
      {
        kind: 'failure',
        atMs: 150,
        failure: { kind: 'transient', retryDelayMs: 25 },
        confirmedProviderFailure: true,
      },
      { kind: 'wakeup', atMs: 175, expectedAttempt: 3 },
    ];

    const uninterrupted = runSequence(policy, events, false);
    const restarted = runSequence(policy, events, true);

    expect(restarted).toEqual(uninterrupted);
    expect(restarted.dispatchCount).toBe(2);
    expect(restarted.terminal).toEqual({ kind: 'exhausted', reason: 'attempts' });
  });
});
