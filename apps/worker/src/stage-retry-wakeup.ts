import {
  decideProviderBreakerRetry,
  type ConfirmedProviderFailure,
  type ProviderBreakerInput,
  type ProviderBreakerRetryInput,
} from './provider-breaker.js';
import type { StageFailure, StagePin } from './stage-retry-policy.js';

export interface StageRetryWakeupCheckpoint {
  pin: StagePin;
  attempts: number;
  failure: StageFailure;
}

export interface StageRetryWakeupScope {
  tenantId: string;
  providerRevision: string;
}

export interface StageRetryWakeupInput {
  /** Original retry and breaker inputs persisted when the failure was recorded. */
  recorded: ProviderBreakerRetryInput;
  /** Workflow pin expected by the waking caller. */
  pin: StagePin;
  /** Attempt number expected to be dispatched next (recorded attempts + 1). */
  expectedAttempt: number;
  /** Expected provider scope for the retry intent. */
  providerScope: StageRetryWakeupScope;
  /** Caller-supplied current checkpoint state read at wakeup time. */
  currentCheckpoint: StageRetryWakeupCheckpoint;
  /** Caller-supplied current breaker window read at wakeup time. */
  currentBreaker: ProviderBreakerInput;
  /** Caller-supplied cancellation state read at wakeup time. */
  cancelled: boolean;
  /** Logical clock at wakeup time (nonnegative safe integer epoch ms). */
  nowMs: number;
}

export type StageRetryWakeupDecision =
  | {
      kind: 'dispatch';
      pin: StagePin;
      providerScope: StageRetryWakeupScope;
      nextAttempt: number;
      nextEligibleAtMs: number;
    }
  | { kind: 'not_due'; nextEligibleAtMs: number; nextAttempt: number }
  | { kind: 'already_advanced'; expectedAttempt: number; currentAttempts: number }
  | { kind: 'exhausted'; reason: 'attempts' | 'deadline' }
  | { kind: 'breaker_open' }
  | { kind: 'permanent' | 'cancelled' | 'unknown_side_effect' };

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function snapshotPin(pin: StagePin): StagePin {
  if (!pin) {
    throw new Error('Invalid stage retry wakeup pin');
  }
  const workflowKey = pin.workflowKey;
  const workflowVersion = pin.workflowVersion;
  const stageId = pin.stageId;
  if (
    typeof workflowKey !== 'string' ||
    workflowKey.length === 0 ||
    typeof stageId !== 'string' ||
    stageId.length === 0 ||
    !Number.isSafeInteger(workflowVersion) ||
    workflowVersion < 1
  ) {
    throw new Error('Invalid stage retry wakeup pin');
  }
  return { workflowKey, workflowVersion, stageId };
}

function pinsEqual(left: StagePin, right: StagePin): boolean {
  return (
    left.workflowKey === right.workflowKey &&
    left.workflowVersion === right.workflowVersion &&
    left.stageId === right.stageId
  );
}

function snapshotScope(scope: StageRetryWakeupScope): StageRetryWakeupScope {
  if (!scope) {
    throw new Error('Invalid stage retry wakeup provider scope');
  }
  const tenantId = scope.tenantId;
  const providerRevision = scope.providerRevision;
  if (!validText(tenantId) || !validText(providerRevision)) {
    throw new Error('Invalid stage retry wakeup provider scope');
  }
  return { tenantId, providerRevision };
}

function snapshotFailure(failure: StageFailure): StageFailure {
  if (!failure) {
    throw new Error('Invalid stage failure');
  }
  switch (failure.kind) {
    case 'permanent':
    case 'cancelled':
    case 'unknown_side_effect':
      return { kind: failure.kind };
    case 'transient':
    case 'rate_limited':
      if (!nonnegativeInteger(failure.retryDelayMs)) {
        throw new Error('Invalid retry delay');
      }
      return { kind: failure.kind, retryDelayMs: failure.retryDelayMs };
    default:
      throw new Error('Invalid stage failure');
  }
}

function snapshotBreaker(breaker: ProviderBreakerInput): ProviderBreakerInput {
  if (!breaker) {
    throw new Error('Invalid provider breaker input');
  }
  const tenantId = breaker.tenantId;
  const providerRevision = breaker.providerRevision;
  const threshold = breaker.threshold;
  const failures = breaker.failures;
  if (
    !validText(tenantId) ||
    !validText(providerRevision) ||
    !Number.isSafeInteger(threshold) ||
    threshold < 1 ||
    !Array.isArray(failures)
  ) {
    throw new Error('Invalid provider breaker input');
  }
  const copiedFailures: ConfirmedProviderFailure[] = failures.map((failure) => {
    if (!failure) {
      throw new Error('Invalid provider failure evidence');
    }
    return {
      attemptId: failure.attemptId,
      tenantId: failure.tenantId,
      providerRevision: failure.providerRevision,
      sequence: failure.sequence,
    };
  });
  return { tenantId, providerRevision, threshold, failures: copiedFailures };
}

/**
 * Pure wakeup check connecting `decideProviderBreakerRetry` to a delayed retry.
 * Recomputes eligibility from the recorded failure timestamp so polling never shifts
 * the retry delay. Performs no timers, persistence, network calls, or default policy.
 */
export function decideStageRetryWakeup(input: StageRetryWakeupInput): StageRetryWakeupDecision {
  if (!input || !input.recorded || !input.recorded.retry || !input.recorded.retry.checkpoint) {
    throw new Error('Invalid stage retry wakeup input');
  }
  if (!input.currentCheckpoint) {
    throw new Error('Invalid stage retry wakeup checkpoint');
  }

  const expectedPin = snapshotPin(input.pin);
  const expectedScope = snapshotScope(input.providerScope);
  const expectedAttempt = input.expectedAttempt;
  const cancelled = input.cancelled;
  const nowMs = input.nowMs;

  if (
    !Number.isSafeInteger(expectedAttempt) ||
    expectedAttempt < 1 ||
    typeof cancelled !== 'boolean' ||
    !nonnegativeInteger(nowMs)
  ) {
    throw new Error('Invalid stage retry wakeup input');
  }

  const recordedPin = snapshotPin(input.recorded.retry.pin);
  const recordedCheckpointPin = snapshotPin(input.recorded.retry.checkpoint.pin);
  const recordedAttempts = input.recorded.retry.checkpoint.attempts;
  const recordedFailure = snapshotFailure(input.recorded.retry.checkpoint.failure);
  const recordedMaxAttempts = input.recorded.retry.maxAttempts;
  const recordedDeadlineMs = input.recorded.retry.deadlineMs;
  const recordedFailureTimeMs = input.recorded.retry.nowMs;
  const recordedBreaker = snapshotBreaker(input.recorded.breaker);

  const currentCheckpointPin = snapshotPin(input.currentCheckpoint.pin);
  const currentAttempts = input.currentCheckpoint.attempts;
  const currentFailure = snapshotFailure(input.currentCheckpoint.failure);
  const currentBreaker = snapshotBreaker(input.currentBreaker);

  if (
    !pinsEqual(expectedPin, recordedPin) ||
    !pinsEqual(expectedPin, recordedCheckpointPin) ||
    !pinsEqual(expectedPin, currentCheckpointPin)
  ) {
    throw new Error('Stage retry wakeup pin mismatch');
  }

  if (
    recordedBreaker.tenantId !== expectedScope.tenantId ||
    recordedBreaker.providerRevision !== expectedScope.providerRevision ||
    currentBreaker.tenantId !== expectedScope.tenantId ||
    currentBreaker.providerRevision !== expectedScope.providerRevision
  ) {
    throw new Error('Stage retry wakeup provider scope mismatch');
  }

  if (!Number.isSafeInteger(currentAttempts) || currentAttempts < 1) {
    throw new Error('Invalid stage retry wakeup checkpoint');
  }

  const recordedRetry = {
    pin: recordedPin,
    checkpoint: {
      pin: recordedCheckpointPin,
      attempts: recordedAttempts,
      failure: recordedFailure,
    },
    maxAttempts: recordedMaxAttempts,
    deadlineMs: recordedDeadlineMs,
    nowMs: recordedFailureTimeMs,
  };

  const recordedDecision = decideProviderBreakerRetry({
    retry: recordedRetry,
    breaker: recordedBreaker,
  });

  if (
    currentFailure.kind === 'unknown_side_effect' ||
    recordedDecision.kind === 'unknown_side_effect'
  ) {
    return { kind: 'unknown_side_effect' };
  }

  if (recordedDecision.kind !== 'retry') {
    return recordedDecision;
  }

  if (currentFailure.kind === 'permanent') {
    return { kind: 'permanent' };
  }

  if (cancelled || currentFailure.kind === 'cancelled') {
    return { kind: 'cancelled' };
  }

  if (currentAttempts > recordedAttempts) {
    return {
      kind: 'already_advanced',
      expectedAttempt: recordedDecision.nextAttempt,
      currentAttempts,
    };
  }

  if (currentAttempts !== recordedAttempts) {
    throw new Error('Stage retry wakeup checkpoint attempt mismatch');
  }

  if (expectedAttempt !== recordedDecision.nextAttempt) {
    throw new Error('Stage retry wakeup expected attempt mismatch');
  }

  if (nowMs >= recordedDeadlineMs) {
    return { kind: 'exhausted', reason: 'deadline' };
  }

  const currentDecision = decideProviderBreakerRetry({
    retry: recordedRetry,
    breaker: currentBreaker,
  });

  if (currentDecision.kind !== 'retry') {
    return currentDecision;
  }

  if (nowMs < recordedDecision.nextEligibleAtMs) {
    return {
      kind: 'not_due',
      nextEligibleAtMs: recordedDecision.nextEligibleAtMs,
      nextAttempt: recordedDecision.nextAttempt,
    };
  }

  return {
    kind: 'dispatch',
    pin: expectedPin,
    providerScope: expectedScope,
    nextAttempt: recordedDecision.nextAttempt,
    nextEligibleAtMs: recordedDecision.nextEligibleAtMs,
  };
}
