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

const SHARED_SCOPE: StageRetryWakeupScope = {
  tenantId: 'tenant-a',
  providerRevision: 'provider-revision-7',
};
const OTHER_REVISION_SCOPE: StageRetryWakeupScope = {
  tenantId: 'tenant-a',
  providerRevision: 'provider-revision-8',
};
const OTHER_TENANT_SCOPE: StageRetryWakeupScope = {
  tenantId: 'tenant-b',
  providerRevision: 'provider-revision-7',
};

const FIXTURE_THRESHOLD = 3;
const FIXTURE_MAX_ATTEMPTS = 4;
const FIXTURE_FAILURE_TIME_MS = 100;
const FIXTURE_DEADLINE_MS = 1000;

const STAGE_A_PIN: StagePin = { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' };
const STAGE_B_PIN: StagePin = { workflowKey: 'review', workflowVersion: 1, stageId: 'summarize' };

const STAGE_A_DELAY_MS = 50; // eligible at 150
const STAGE_B_DELAY_MS = 100; // eligible at 200

function makeFailure(
  attemptId: string,
  sequence: number,
  scope: StageRetryWakeupScope = SHARED_SCOPE,
): ConfirmedProviderFailure {
  return {
    attemptId,
    tenantId: scope.tenantId,
    providerRevision: scope.providerRevision,
    sequence,
  };
}

function makeBreaker(
  failures: ConfirmedProviderFailure[],
  scope: StageRetryWakeupScope = SHARED_SCOPE,
  threshold: number = FIXTURE_THRESHOLD,
): ProviderBreakerInput {
  return {
    tenantId: scope.tenantId,
    providerRevision: scope.providerRevision,
    threshold,
    failures,
  };
}

function makeRetryInput(
  pin: StagePin,
  retryDelayMs: number,
  attempts: number = 1,
): StageRetryInput {
  return {
    pin: { ...pin },
    checkpoint: {
      pin: { ...pin },
      attempts,
      failure: { kind: 'transient', retryDelayMs },
    },
    maxAttempts: FIXTURE_MAX_ATTEMPTS,
    deadlineMs: FIXTURE_DEADLINE_MS,
    nowMs: FIXTURE_FAILURE_TIME_MS,
  };
}

function makeRecorded(
  pin: StagePin,
  retryDelayMs: number,
  initialFailures: ConfirmedProviderFailure[],
  scope: StageRetryWakeupScope = SHARED_SCOPE,
): ProviderBreakerRetryInput {
  return {
    retry: makeRetryInput(pin, retryDelayMs),
    breaker: makeBreaker(initialFailures, scope),
  };
}

function roundTripJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('shared provider breaker across independent stage retries', () => {
  it('blocks the second stage at wakeup after the first stage failure opens the shared window', () => {
    const initialWindow: ConfirmedProviderFailure[] = [
      makeFailure('attempt-1', 1),
      makeFailure('attempt-2', 2),
    ];

    const stageARecorded = makeRecorded(STAGE_A_PIN, STAGE_A_DELAY_MS, initialWindow);
    const stageBRecorded = makeRecorded(STAGE_B_PIN, STAGE_B_DELAY_MS, initialWindow);

    // Both stages are eligible to retry when evaluated against the initial window below threshold.
    expect(decideStageRetry(stageARecorded.retry)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
    expect(decideStageRetry(stageBRecorded.retry)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 200,
      nextAttempt: 2,
    });
    expect(decideProviderBreakerRetry(stageARecorded)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
    expect(decideProviderBreakerRetry(stageBRecorded)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 200,
      nextAttempt: 2,
    });

    // Neither stage is due before its eligible timestamp.
    expect(
      decideStageRetryWakeup({
        recorded: stageARecorded,
        pin: STAGE_A_PIN,
        expectedAttempt: 2,
        providerScope: SHARED_SCOPE,
        currentCheckpoint: stageARecorded.retry.checkpoint,
        currentBreaker: makeBreaker(initialWindow),
        cancelled: false,
        nowMs: 149,
      }),
    ).toEqual({
      kind: 'not_due',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });

    // Stage A is permitted to dispatch at its eligible time while Stage B is still waiting.
    expect(
      decideStageRetryWakeup({
        recorded: stageARecorded,
        pin: STAGE_A_PIN,
        expectedAttempt: 2,
        providerScope: SHARED_SCOPE,
        currentCheckpoint: stageARecorded.retry.checkpoint,
        currentBreaker: makeBreaker(initialWindow),
        cancelled: false,
        nowMs: 150,
      }),
    ).toEqual({
      kind: 'dispatch',
      pin: STAGE_A_PIN,
      providerScope: SHARED_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: 150,
    });
    expect(
      decideStageRetryWakeup({
        recorded: stageBRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: SHARED_SCOPE,
        currentCheckpoint: stageBRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(initialWindow),
        cancelled: false,
        nowMs: 150,
      }),
    ).toEqual({
      kind: 'not_due',
      nextEligibleAtMs: 200,
      nextAttempt: 2,
    });

    // Stage A's permitted attempt fails and is confirmed in the shared window observed by Stage B.
    const openedWindow: ConfirmedProviderFailure[] = [
      ...initialWindow,
      makeFailure('stage-a-attempt-2', 3),
    ];

    // Stage B's stage-local retry policy would still permit retry without the shared breaker.
    expect(decideStageRetry(stageBRecorded.retry)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 200,
      nextAttempt: 2,
    });
    expect(
      decideProviderBreakerRetry({
        retry: stageBRecorded.retry,
        breaker: makeBreaker(openedWindow),
      }),
    ).toEqual({ kind: 'breaker_open' });

    // Stage B cannot dispatch at its exact eligible time or after its delay has expired.
    for (const nowMs of [200, 250]) {
      expect(
        decideStageRetryWakeup({
          recorded: stageBRecorded,
          pin: STAGE_B_PIN,
          expectedAttempt: 2,
          providerScope: SHARED_SCOPE,
          currentCheckpoint: stageBRecorded.retry.checkpoint,
          currentBreaker: makeBreaker(openedWindow),
          cancelled: false,
          nowMs,
        }),
      ).toEqual({ kind: 'breaker_open' });
    }
  });

  it('counts duplicated failure receipts once and distinguishes distinct attempt IDs', () => {
    const initialWindow: ConfirmedProviderFailure[] = [
      makeFailure('attempt-1', 1),
      makeFailure('attempt-2', 2),
    ];
    const stageBRecorded = makeRecorded(STAGE_B_PIN, STAGE_B_DELAY_MS, initialWindow);

    // Duplicating existing receipts does not cross the threshold of 3 unique attempts.
    const duplicatedBelowThreshold: ConfirmedProviderFailure[] = [
      makeFailure('attempt-1', 1),
      makeFailure('attempt-2', 2),
      makeFailure('attempt-1', 1),
      makeFailure('attempt-2', 2),
    ];
    expect(
      decideStageRetryWakeup({
        recorded: stageBRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: SHARED_SCOPE,
        currentCheckpoint: stageBRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(duplicatedBelowThreshold),
        cancelled: false,
        nowMs: 200,
      }),
    ).toEqual({
      kind: 'dispatch',
      pin: STAGE_B_PIN,
      providerScope: SHARED_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: 200,
    });

    // A distinct third attempt ID opens the breaker; duplicating it identically keeps it open.
    const openedWithDuplicate: ConfirmedProviderFailure[] = [
      makeFailure('attempt-1', 1),
      makeFailure('attempt-2', 2),
      makeFailure('stage-a-attempt-2', 3),
      makeFailure('stage-a-attempt-2', 3),
    ];
    expect(
      decideStageRetryWakeup({
        recorded: stageBRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: SHARED_SCOPE,
        currentCheckpoint: stageBRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(openedWithDuplicate),
        cancelled: false,
        nowMs: 200,
      }),
    ).toEqual({ kind: 'breaker_open' });

    // A conflicting sequence for an existing attempt ID is rejected.
    const conflictingReceipt: ConfirmedProviderFailure[] = [
      makeFailure('attempt-1', 1),
      makeFailure('attempt-2', 2),
      makeFailure('attempt-1', 3),
    ];
    expect(() =>
      decideStageRetryWakeup({
        recorded: stageBRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: SHARED_SCOPE,
        currentCheckpoint: stageBRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(conflictingReceipt),
        cancelled: false,
        nowMs: 200,
      }),
    ).toThrow('Conflicting provider failure evidence');
  });

  it('keeps a different provider revision and a separate tenant isolated as controls', () => {
    const sharedOpenedWindow: ConfirmedProviderFailure[] = [
      makeFailure('attempt-1', 1, SHARED_SCOPE),
      makeFailure('attempt-2', 2, SHARED_SCOPE),
      makeFailure('stage-a-attempt-2', 3, SHARED_SCOPE),
    ];

    const otherRevisionInitialWindow: ConfirmedProviderFailure[] = [
      makeFailure('rev8-attempt-1', 1, OTHER_REVISION_SCOPE),
      makeFailure('rev8-attempt-2', 2, OTHER_REVISION_SCOPE),
    ];
    const otherRevisionRecorded = makeRecorded(
      STAGE_B_PIN,
      STAGE_B_DELAY_MS,
      otherRevisionInitialWindow,
      OTHER_REVISION_SCOPE,
    );

    expect(
      decideStageRetryWakeup({
        recorded: otherRevisionRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: OTHER_REVISION_SCOPE,
        currentCheckpoint: otherRevisionRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(otherRevisionInitialWindow, OTHER_REVISION_SCOPE),
        cancelled: false,
        nowMs: 200,
      }),
    ).toEqual({
      kind: 'dispatch',
      pin: STAGE_B_PIN,
      providerScope: OTHER_REVISION_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: 200,
    });

    // Injecting a failure from provider-revision-7 into provider-revision-8 is rejected.
    expect(() =>
      decideStageRetryWakeup({
        recorded: otherRevisionRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: OTHER_REVISION_SCOPE,
        currentCheckpoint: otherRevisionRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(
          [...otherRevisionInitialWindow, makeFailure('stage-a-attempt-2', 3, SHARED_SCOPE)],
          OTHER_REVISION_SCOPE,
        ),
        cancelled: false,
        nowMs: 200,
      }),
    ).toThrow('Invalid provider failure evidence');

    const otherTenantInitialWindow: ConfirmedProviderFailure[] = [
      makeFailure('tenantb-attempt-1', 1, OTHER_TENANT_SCOPE),
      makeFailure('tenantb-attempt-2', 2, OTHER_TENANT_SCOPE),
    ];
    const otherTenantRecorded = makeRecorded(
      STAGE_B_PIN,
      STAGE_B_DELAY_MS,
      otherTenantInitialWindow,
      OTHER_TENANT_SCOPE,
    );

    expect(
      decideStageRetryWakeup({
        recorded: otherTenantRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: OTHER_TENANT_SCOPE,
        currentCheckpoint: otherTenantRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(otherTenantInitialWindow, OTHER_TENANT_SCOPE),
        cancelled: false,
        nowMs: 200,
      }),
    ).toEqual({
      kind: 'dispatch',
      pin: STAGE_B_PIN,
      providerScope: OTHER_TENANT_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: 200,
    });

    // Cross-tenant window reuse is rejected rather than contaminating the separate tenant.
    expect(() =>
      decideStageRetryWakeup({
        recorded: otherTenantRecorded,
        pin: STAGE_B_PIN,
        expectedAttempt: 2,
        providerScope: OTHER_TENANT_SCOPE,
        currentCheckpoint: otherTenantRecorded.retry.checkpoint,
        currentBreaker: makeBreaker(sharedOpenedWindow, OTHER_TENANT_SCOPE),
        cancelled: false,
        nowMs: 200,
      }),
    ).toThrow('Invalid provider failure evidence');
  });

  it('replays serialized checkpoints in both orders while preserving original pins and attempt counts', () => {
    const initialWindow: ConfirmedProviderFailure[] = [
      makeFailure('attempt-1', 1),
      makeFailure('attempt-2', 2),
    ];
    const openedWindow: ConfirmedProviderFailure[] = [
      ...initialWindow,
      makeFailure('stage-a-attempt-2', 3),
    ];

    const stageASerialized = JSON.stringify({
      id: 'stage-a',
      recorded: makeRecorded(STAGE_A_PIN, STAGE_A_DELAY_MS, initialWindow),
      checkpoint: {
        pin: STAGE_A_PIN,
        attempts: 1,
        failure: { kind: 'transient', retryDelayMs: STAGE_A_DELAY_MS },
      } satisfies StageRetryWakeupCheckpoint,
      wakeupAtMs: 150,
    });
    const stageBSerialized = JSON.stringify({
      id: 'stage-b',
      recorded: makeRecorded(STAGE_B_PIN, STAGE_B_DELAY_MS, initialWindow),
      checkpoint: {
        pin: STAGE_B_PIN,
        attempts: 1,
        failure: { kind: 'transient', retryDelayMs: STAGE_B_DELAY_MS },
      } satisfies StageRetryWakeupCheckpoint,
      wakeupAtMs: 200,
    });

    interface SerializedEntry {
      id: string;
      recorded: ProviderBreakerRetryInput;
      checkpoint: StageRetryWakeupCheckpoint;
      wakeupAtMs: number;
    }

    function replay(order: readonly string[], window: ConfirmedProviderFailure[]) {
      const results = new Map<string, ReturnType<typeof decideStageRetryWakeup>>();
      const survived = new Map<string, { pin: StagePin; attempts: number }>();

      for (const id of order) {
        const raw = id === 'stage-a' ? stageASerialized : stageBSerialized;
        const parsed = JSON.parse(raw) as SerializedEntry;
        const windowCopy = roundTripJson(window);
        const decision = decideStageRetryWakeup({
          recorded: parsed.recorded,
          pin: parsed.checkpoint.pin,
          expectedAttempt: parsed.checkpoint.attempts + 1,
          providerScope: SHARED_SCOPE,
          currentCheckpoint: parsed.checkpoint,
          currentBreaker: makeBreaker(windowCopy),
          cancelled: false,
          nowMs: parsed.wakeupAtMs,
        });
        results.set(id, decision);
        survived.set(id, {
          pin: parsed.checkpoint.pin,
          attempts: parsed.checkpoint.attempts,
        });
      }

      return { results, survived };
    }

    const forwardClosed = replay(['stage-a', 'stage-b'], initialWindow);
    const reverseClosed = replay(['stage-b', 'stage-a'], initialWindow);

    expect(forwardClosed.results.get('stage-a')).toEqual({
      kind: 'dispatch',
      pin: STAGE_A_PIN,
      providerScope: SHARED_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: 150,
    });
    expect(forwardClosed.results.get('stage-b')).toEqual({
      kind: 'dispatch',
      pin: STAGE_B_PIN,
      providerScope: SHARED_SCOPE,
      nextAttempt: 2,
      nextEligibleAtMs: 200,
    });
    expect(reverseClosed.results.get('stage-a')).toEqual(forwardClosed.results.get('stage-a'));
    expect(reverseClosed.results.get('stage-b')).toEqual(forwardClosed.results.get('stage-b'));

    const forwardOpened = replay(['stage-a', 'stage-b'], openedWindow);
    const reverseOpened = replay(['stage-b', 'stage-a'], openedWindow);

    expect(forwardOpened.results.get('stage-a')).toEqual({ kind: 'breaker_open' });
    expect(forwardOpened.results.get('stage-b')).toEqual({ kind: 'breaker_open' });
    expect(reverseOpened.results.get('stage-a')).toEqual(forwardOpened.results.get('stage-a'));
    expect(reverseOpened.results.get('stage-b')).toEqual(forwardOpened.results.get('stage-b'));

    for (const run of [forwardClosed, reverseClosed, forwardOpened, reverseOpened]) {
      expect(run.survived.get('stage-a')).toEqual({ pin: STAGE_A_PIN, attempts: 1 });
      expect(run.survived.get('stage-b')).toEqual({ pin: STAGE_B_PIN, attempts: 1 });
    }
  });
});
