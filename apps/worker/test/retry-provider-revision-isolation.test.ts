import { describe, expect, it } from 'vitest';
import {
  decideProviderBreakerRetry,
  type ConfirmedProviderFailure,
  type ProviderBreakerInput,
  type ProviderBreakerRetryInput,
} from '../src/provider-breaker.js';
import {
  decideStageRetry,
  type StagePin,
  type StageRetryInput,
} from '../src/stage-retry-policy.js';
import {
  decideStageRetryWakeup,
  type StageRetryWakeupCheckpoint,
  type StageRetryWakeupScope,
} from '../src/stage-retry-wakeup.js';

const REVISION_A_SCOPE: StageRetryWakeupScope = {
  tenantId: 'tenant-1',
  providerRevision: 'provider-rev-a',
};
const REVISION_B_SCOPE: StageRetryWakeupScope = {
  tenantId: 'tenant-1',
  providerRevision: 'provider-rev-b',
};
const SECOND_TENANT_SCOPE: StageRetryWakeupScope = {
  tenantId: 'tenant-2',
  providerRevision: 'provider-rev-a',
};

const STAGE_PIN_V1: StagePin = {
  workflowKey: 'review',
  workflowVersion: 1,
  stageId: 'analyze',
};
const STAGE_PIN_V2: StagePin = {
  workflowKey: 'review',
  workflowVersion: 2,
  stageId: 'analyze',
};

const THRESHOLD = 3;
const MAX_ATTEMPTS = 3;
const RECORDED_AT_MS = 1000;
const RETRY_DELAY_MS = 500;
const ELIGIBLE_AT_MS = RECORDED_AT_MS + RETRY_DELAY_MS; // 1500
const DEADLINE_MS = 5000;

function makeFailure(
  attemptId: string,
  sequence: number,
  scope: StageRetryWakeupScope,
): ConfirmedProviderFailure {
  return {
    attemptId,
    tenantId: scope.tenantId,
    providerRevision: scope.providerRevision,
    sequence,
  };
}

function makeBreaker(
  scope: StageRetryWakeupScope,
  failures: ConfirmedProviderFailure[],
  threshold: number = THRESHOLD,
): ProviderBreakerInput {
  return {
    tenantId: scope.tenantId,
    providerRevision: scope.providerRevision,
    threshold,
    failures,
  };
}

function makeRetryInput(
  pin: StagePin = STAGE_PIN_V1,
  attempts: number = 1,
  retryDelayMs: number = RETRY_DELAY_MS,
): StageRetryInput {
  return {
    pin: { ...pin },
    checkpoint: {
      pin: { ...pin },
      attempts,
      failure: { kind: 'transient', retryDelayMs },
    },
    maxAttempts: MAX_ATTEMPTS,
    deadlineMs: DEADLINE_MS,
    nowMs: RECORDED_AT_MS,
  };
}

function makeRecordedWakeup(
  scope: StageRetryWakeupScope,
  failures: ConfirmedProviderFailure[],
  pin: StagePin = STAGE_PIN_V1,
): ProviderBreakerRetryInput {
  return {
    retry: makeRetryInput(pin),
    breaker: makeBreaker(scope, failures),
  };
}

function roundTripJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('stage retry wakeup provider revision isolation', () => {
  it('isolates two provider revisions for the same tenant sharing stage ID, times, and attempts', () => {
    const revAInitialFailures: ConfirmedProviderFailure[] = [
      makeFailure('rev-a-attempt-1', 1, REVISION_A_SCOPE),
      makeFailure('rev-a-attempt-2', 2, REVISION_A_SCOPE),
    ];
    const revBOpenedFailures: ConfirmedProviderFailure[] = [
      makeFailure('rev-b-attempt-1', 1, REVISION_B_SCOPE),
      makeFailure('rev-b-attempt-2', 2, REVISION_B_SCOPE),
      makeFailure('rev-b-attempt-3', 3, REVISION_B_SCOPE),
    ];

    const recordedRevA = makeRecordedWakeup(REVISION_A_SCOPE, revAInitialFailures);
    const savedWakeup = roundTripJson({
      recorded: recordedRevA,
      pin: STAGE_PIN_V1,
      expectedAttempt: 2,
      checkpoint: {
        pin: STAGE_PIN_V1,
        attempts: 1,
        failure: { kind: 'transient', retryDelayMs: RETRY_DELAY_MS },
      } satisfies StageRetryWakeupCheckpoint,
    });

    // Retry planning and breaker evaluation allow revision A to schedule a delayed retry.
    expect(decideStageRetry(savedWakeup.recorded.retry)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: ELIGIBLE_AT_MS,
      nextAttempt: 2,
    });
    expect(decideProviderBreakerRetry(savedWakeup.recorded)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: ELIGIBLE_AT_MS,
      nextAttempt: 2,
    });

    // Revision B uses the exact same stage pin, logical clock, and attempt number, but is open.
    const revBRetry = makeRetryInput(STAGE_PIN_V1);
    const revBOpenedBreaker = makeBreaker(REVISION_B_SCOPE, revBOpenedFailures);
    expect(decideStageRetry(revBRetry)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: ELIGIBLE_AT_MS,
      nextAttempt: 2,
    });
    expect(decideProviderBreakerRetry({ retry: revBRetry, breaker: revBOpenedBreaker })).toEqual({
      kind: 'breaker_open',
    });

    // Delivering the saved revision A wakeup against revision B's scope or breaker is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(savedWakeup.recorded),
        pin: savedWakeup.pin,
        expectedAttempt: savedWakeup.expectedAttempt,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: savedWakeup.checkpoint,
        currentBreaker: roundTripJson(revBOpenedBreaker),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Stage retry wakeup provider scope mismatch');

    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(savedWakeup.recorded),
        pin: savedWakeup.pin,
        expectedAttempt: savedWakeup.expectedAttempt,
        providerScope: REVISION_B_SCOPE,
        currentCheckpoint: savedWakeup.checkpoint,
        currentBreaker: roundTripJson(revBOpenedBreaker),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Stage retry wakeup provider scope mismatch');

    // Injecting a confirmed failure from revision B into revision A's breaker window is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(savedWakeup.recorded),
        pin: savedWakeup.pin,
        expectedAttempt: savedWakeup.expectedAttempt,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: savedWakeup.checkpoint,
        currentBreaker: makeBreaker(REVISION_A_SCOPE, [
          ...revAInitialFailures,
          makeFailure('rev-b-attempt-3', 3, REVISION_B_SCOPE),
        ]),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Invalid provider failure evidence');

    // Properly scoped revision A remains not_due before ELIGIBLE_AT_MS and dispatches at it.
    expect(
      decideStageRetryWakeup({
        recorded: roundTripJson(savedWakeup.recorded),
        pin: savedWakeup.pin,
        expectedAttempt: savedWakeup.expectedAttempt,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: savedWakeup.checkpoint,
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAInitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS - 1,
      }),
    ).toEqual({
      kind: 'not_due',
      nextEligibleAtMs: ELIGIBLE_AT_MS,
      nextAttempt: 2,
    });

    expect(
      decideStageRetryWakeup({
        recorded: roundTripJson(savedWakeup.recorded),
        pin: savedWakeup.pin,
        expectedAttempt: savedWakeup.expectedAttempt,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: savedWakeup.checkpoint,
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAInitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toEqual({
      kind: 'dispatch',
      pin: STAGE_PIN_V1,
      providerScope: REVISION_A_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: ELIGIBLE_AT_MS,
    });

    // A later confirmed failure opening revision A's own breaker prevents its own dispatch.
    const revAOpenedFailures: ConfirmedProviderFailure[] = [
      ...revAInitialFailures,
      makeFailure('rev-a-attempt-3', 3, REVISION_A_SCOPE),
    ];
    const revAOpenedBreaker = makeBreaker(REVISION_A_SCOPE, revAOpenedFailures);

    expect(decideStageRetry(savedWakeup.recorded.retry)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: ELIGIBLE_AT_MS,
      nextAttempt: 2,
    });
    expect(
      decideProviderBreakerRetry({
        retry: savedWakeup.recorded.retry,
        breaker: revAOpenedBreaker,
      }),
    ).toEqual({ kind: 'breaker_open' });

    for (const nowMs of [ELIGIBLE_AT_MS, ELIGIBLE_AT_MS + 100]) {
      expect(
        decideStageRetryWakeup({
          recorded: roundTripJson(savedWakeup.recorded),
          pin: savedWakeup.pin,
          expectedAttempt: savedWakeup.expectedAttempt,
          providerScope: REVISION_A_SCOPE,
          currentCheckpoint: savedWakeup.checkpoint,
          currentBreaker: roundTripJson(revAOpenedBreaker),
          cancelled: false,
          nowMs,
        }),
      ).toEqual({ kind: 'breaker_open' });
    }
  });

  it('isolates a second tenant sharing the same provider revision, stage ID, times, and attempts', () => {
    const tenant1OpenedFailures: ConfirmedProviderFailure[] = [
      makeFailure('t1-rev-a-1', 1, REVISION_A_SCOPE),
      makeFailure('t1-rev-a-2', 2, REVISION_A_SCOPE),
      makeFailure('t1-rev-a-3', 3, REVISION_A_SCOPE),
    ];
    const tenant2InitialFailures: ConfirmedProviderFailure[] = [
      makeFailure('t2-rev-a-1', 1, SECOND_TENANT_SCOPE),
      makeFailure('t2-rev-a-2', 2, SECOND_TENANT_SCOPE),
    ];

    const recordedTenant2 = makeRecordedWakeup(SECOND_TENANT_SCOPE, tenant2InitialFailures);
    const tenant1OpenedBreaker = makeBreaker(REVISION_A_SCOPE, tenant1OpenedFailures);
    const checkpoint: StageRetryWakeupCheckpoint = {
      pin: STAGE_PIN_V1,
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: RETRY_DELAY_MS },
    };

    expect(decideProviderBreakerRetry(recordedTenant2)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: ELIGIBLE_AT_MS,
      nextAttempt: 2,
    });
    expect(
      decideProviderBreakerRetry({
        retry: makeRetryInput(STAGE_PIN_V1),
        breaker: tenant1OpenedBreaker,
      }),
    ).toEqual({ kind: 'breaker_open' });

    // Cross-tenant wakeup delivery against tenant-1's breaker is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedTenant2),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: SECOND_TENANT_SCOPE,
        currentCheckpoint: checkpoint,
        currentBreaker: roundTripJson(tenant1OpenedBreaker),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Stage retry wakeup provider scope mismatch');

    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedTenant2),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: checkpoint,
        currentBreaker: roundTripJson(tenant1OpenedBreaker),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Stage retry wakeup provider scope mismatch');

    // Cross-tenant failure evidence inside tenant-2's breaker window is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedTenant2),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: SECOND_TENANT_SCOPE,
        currentCheckpoint: checkpoint,
        currentBreaker: makeBreaker(SECOND_TENANT_SCOPE, [
          ...tenant2InitialFailures,
          makeFailure('t1-rev-a-3', 3, REVISION_A_SCOPE),
        ]),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Invalid provider failure evidence');

    // Tenant-2 remains eligible under its own history.
    expect(
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedTenant2),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: SECOND_TENANT_SCOPE,
        currentCheckpoint: checkpoint,
        currentBreaker: makeBreaker(SECOND_TENANT_SCOPE, roundTripJson(tenant2InitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toEqual({
      kind: 'dispatch',
      pin: STAGE_PIN_V1,
      providerScope: SECOND_TENANT_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: ELIGIBLE_AT_MS,
    });

    // A later confirmed failure in tenant-2's own history opens its breaker.
    const tenant2OpenedBreaker = makeBreaker(SECOND_TENANT_SCOPE, [
      ...tenant2InitialFailures,
      makeFailure('t2-rev-a-3', 3, SECOND_TENANT_SCOPE),
    ]);
    expect(
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedTenant2),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: SECOND_TENANT_SCOPE,
        currentCheckpoint: checkpoint,
        currentBreaker: roundTripJson(tenant2OpenedBreaker),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toEqual({ kind: 'breaker_open' });
  });

  it('rejects a changed workflow version and reports an already advanced checkpoint', () => {
    const revAInitialFailures: ConfirmedProviderFailure[] = [
      makeFailure('rev-a-attempt-1', 1, REVISION_A_SCOPE),
      makeFailure('rev-a-attempt-2', 2, REVISION_A_SCOPE),
    ];
    const revAOpenedFailures: ConfirmedProviderFailure[] = [
      ...revAInitialFailures,
      makeFailure('rev-a-attempt-3', 3, REVISION_A_SCOPE),
    ];

    const recordedV1 = makeRecordedWakeup(REVISION_A_SCOPE, revAInitialFailures, STAGE_PIN_V1);
    const v1Checkpoint: StageRetryWakeupCheckpoint = {
      pin: STAGE_PIN_V1,
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: RETRY_DELAY_MS },
    };

    // Changing only the caller's expected workflow version is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedV1),
        pin: STAGE_PIN_V2,
        expectedAttempt: 2,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: v1Checkpoint,
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAInitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Stage retry wakeup pin mismatch');

    // Changing only the current checkpoint's workflow version is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedV1),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: { ...v1Checkpoint, pin: STAGE_PIN_V2 },
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAInitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Stage retry wakeup pin mismatch');

    // A wakeup recorded and delivered consistently under workflow version 2 dispatches cleanly.
    const recordedV2 = makeRecordedWakeup(REVISION_A_SCOPE, revAInitialFailures, STAGE_PIN_V2);
    expect(
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedV2),
        pin: STAGE_PIN_V2,
        expectedAttempt: 2,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: { ...v1Checkpoint, pin: STAGE_PIN_V2 },
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAInitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toEqual({
      kind: 'dispatch',
      pin: STAGE_PIN_V2,
      providerScope: REVISION_A_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: ELIGIBLE_AT_MS,
    });

    // An already advanced checkpoint returns already_advanced without dispatching.
    const advancedCheckpoint: StageRetryWakeupCheckpoint = {
      pin: STAGE_PIN_V1,
      attempts: 2,
      failure: { kind: 'transient', retryDelayMs: RETRY_DELAY_MS },
    };
    expect(
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedV1),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: advancedCheckpoint,
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAInitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toEqual({
      kind: 'already_advanced',
      expectedAttempt: 2,
      currentAttempts: 2,
    });

    // Already advanced checkpoint still reports already_advanced even if the breaker later opened.
    expect(
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedV1),
        pin: STAGE_PIN_V1,
        expectedAttempt: 2,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: advancedCheckpoint,
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAOpenedFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toEqual({
      kind: 'already_advanced',
      expectedAttempt: 2,
      currentAttempts: 2,
    });

    // Mismatched expectedAttempt when the checkpoint has not advanced is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: roundTripJson(recordedV1),
        pin: STAGE_PIN_V1,
        expectedAttempt: 3,
        providerScope: REVISION_A_SCOPE,
        currentCheckpoint: v1Checkpoint,
        currentBreaker: makeBreaker(REVISION_A_SCOPE, roundTripJson(revAInitialFailures)),
        cancelled: false,
        nowMs: ELIGIBLE_AT_MS,
      }),
    ).toThrow('Stage retry wakeup expected attempt mismatch');
  });
});
