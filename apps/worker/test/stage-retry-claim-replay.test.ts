import { describe, expect, it } from 'vitest';
import type { ProviderBreakerInput, ProviderBreakerRetryInput } from '../src/provider-breaker.js';
import type { StagePin } from '../src/stage-retry-policy.js';
import {
  decideStageRetryWakeup,
  type StageRetryWakeupCheckpoint,
  type StageRetryWakeupDecision,
  type StageRetryWakeupScope,
} from '../src/stage-retry-wakeup.js';

interface CheckpointKey {
  runId: string;
  tenantId: string;
  providerRevision: string;
  workflowKey: string;
  workflowVersion: number;
  stageId: string;
}

interface StoredRetryState {
  key: CheckpointKey;
  recorded: ProviderBreakerRetryInput;
  currentCheckpoint: StageRetryWakeupCheckpoint;
  currentBreaker: ProviderBreakerInput;
  cancelled: boolean;
}

interface ClaimResult {
  claimed: boolean;
  decision: StageRetryWakeupDecision;
  consumerId: string;
}

interface SimulatedDispatch {
  runId: string;
  pin: StagePin;
  providerScope: StageRetryWakeupScope;
  consumerId: string;
  attempt: number;
  nextEligibleAtMs: number;
  claimedAtMs: number;
}

function keyString(key: CheckpointKey): string {
  return JSON.stringify([
    key.runId,
    key.tenantId,
    key.providerRevision,
    key.workflowKey,
    key.workflowVersion,
    key.stageId,
  ]);
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Test-only in-memory checkpoint store with an atomic compare-and-claim operation.
 *
 * Guarantees provided ONLY by this fixture (not by decideStageRetryWakeup):
 * - Single-threaded synchronous serialization of compareAndClaim
 * - Isolation across independent runs sharing a stage name via composite keys
 * - Fresh-fact re-read and snapshot cloning at observation and claim time
 * - One-time advancement of currentCheckpoint.attempts and simulated dispatch logging
 */
class SharedCheckpointFixture {
  private readonly states = new Map<string, StoredRetryState>();
  readonly dispatches: SimulatedDispatch[] = [];

  seed(state: StoredRetryState): void {
    const id = keyString(state.key);
    if (this.states.has(id)) {
      throw new Error(`Duplicate fixture key: ${id}`);
    }
    this.states.set(id, structuredClone(state));
  }

  readSnapshot(key: CheckpointKey): StoredRetryState {
    const state = this.states.get(keyString(key));
    if (!state) {
      throw new Error(`Missing fixture key: ${keyString(key)}`);
    }
    return structuredClone(state);
  }

  update(key: CheckpointKey, updater: (state: StoredRetryState) => void): void {
    const state = this.states.get(keyString(key));
    if (!state) {
      throw new Error(`Missing fixture key: ${keyString(key)}`);
    }
    updater(state);
  }

  /**
   * Atomically re-evaluates decideStageRetryWakeup against the latest stored facts
   * and advances checkpoint.attempts only when the claim is still eligible and the
   * attempt matches the caller's expectedAttempt.
   */
  compareAndClaim(
    key: CheckpointKey,
    consumerId: string,
    expectedAttempt: number,
    nowMs: number,
  ): ClaimResult {
    const state = this.states.get(keyString(key));
    if (!state) {
      throw new Error(`Missing fixture key: ${keyString(key)}`);
    }

    const decision = decideStageRetryWakeup({
      recorded: structuredClone(state.recorded),
      pin: structuredClone(state.key),
      expectedAttempt,
      providerScope: {
        tenantId: state.key.tenantId,
        providerRevision: state.key.providerRevision,
      },
      currentCheckpoint: structuredClone(state.currentCheckpoint),
      currentBreaker: structuredClone(state.currentBreaker),
      cancelled: state.cancelled,
      nowMs,
    });

    if (decision.kind !== 'dispatch') {
      return { claimed: false, decision, consumerId };
    }

    if (state.currentCheckpoint.attempts + 1 !== expectedAttempt) {
      return {
        claimed: false,
        decision: {
          kind: 'already_advanced',
          expectedAttempt,
          currentAttempts: state.currentCheckpoint.attempts,
        },
        consumerId,
      };
    }

    state.currentCheckpoint.attempts = decision.nextAttempt;
    this.dispatches.push({
      runId: state.key.runId,
      pin: decision.pin,
      providerScope: decision.providerScope,
      consumerId,
      attempt: decision.nextAttempt,
      nextEligibleAtMs: decision.nextEligibleAtMs,
      claimedAtMs: nowMs,
    });

    return { claimed: true, decision, consumerId };
  }
}

const basePin: StagePin = { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' };
const baseScope: StageRetryWakeupScope = {
  tenantId: 'tenant-a',
  providerRevision: 'provider-revision-7',
};

function makeKey(runId: string, pin: StagePin = basePin): CheckpointKey {
  return {
    runId,
    tenantId: baseScope.tenantId,
    providerRevision: baseScope.providerRevision,
    workflowKey: pin.workflowKey,
    workflowVersion: pin.workflowVersion,
    stageId: pin.stageId,
  };
}

function makeSeedState(runId: string, pin: StagePin = basePin): StoredRetryState {
  const breaker: ProviderBreakerInput = {
    ...baseScope,
    threshold: 3,
    failures: [
      { attemptId: 'attempt-1', ...baseScope, sequence: 1 },
      { attemptId: 'attempt-2', ...baseScope, sequence: 2 },
    ],
  };

  const checkpoint: StageRetryWakeupCheckpoint = {
    pin: { ...pin },
    attempts: 1,
    failure: { kind: 'transient', retryDelayMs: 50 },
  };

  return {
    key: makeKey(runId, pin),
    recorded: {
      retry: {
        pin: { ...pin },
        checkpoint: structuredClone(checkpoint),
        maxAttempts: 4,
        deadlineMs: 1000,
        nowMs: 100,
      },
      breaker: structuredClone(breaker),
    },
    currentCheckpoint: structuredClone(checkpoint),
    currentBreaker: structuredClone(breaker),
    cancelled: false,
  };
}

function evaluateSnapshot(
  snapshot: StoredRetryState,
  expectedAttempt: number,
  nowMs: number,
): StageRetryWakeupDecision {
  return decideStageRetryWakeup({
    recorded: snapshot.recorded,
    pin: {
      workflowKey: snapshot.key.workflowKey,
      workflowVersion: snapshot.key.workflowVersion,
      stageId: snapshot.key.stageId,
    },
    expectedAttempt,
    providerScope: {
      tenantId: snapshot.key.tenantId,
      providerRevision: snapshot.key.providerRevision,
    },
    currentCheckpoint: snapshot.currentCheckpoint,
    currentBreaker: snapshot.currentBreaker,
    cancelled: snapshot.cancelled,
    nowMs,
  });
}

describe('stage retry claim replay boundary', () => {
  it.each(['consumer-a', 'consumer-b'] as const)(
    'allows only one dispatch when both consumers observe eligibility before %s claims first',
    async (winner) => {
      const fixture = new SharedCheckpointFixture();
      const key = makeKey('run-1');
      fixture.seed(makeSeedState('run-1'));

      const observed = new Set<string>();
      const bothObserved = createDeferred();
      const winnerClaimed = createDeferred();

      async function runConsumer(consumerId: 'consumer-a' | 'consumer-b', nowMs: number) {
        const snapshot = fixture.readSnapshot(key);
        const initialDecision = evaluateSnapshot(snapshot, 2, nowMs);
        expect(initialDecision).toEqual({
          kind: 'dispatch',
          pin: { ...basePin },
          providerScope: { ...baseScope },
          nextAttempt: 2,
          nextEligibleAtMs: 150,
        });

        observed.add(consumerId);
        if (observed.size === 2) {
          bothObserved.resolve();
        }
        await bothObserved.promise;

        if (consumerId !== winner) {
          await winnerClaimed.promise;
        }

        const result = fixture.compareAndClaim(key, consumerId, 2, nowMs);
        if (consumerId === winner) {
          winnerClaimed.resolve();
        }
        return { initialDecision, result };
      }

      const [first, second] = await Promise.all([
        runConsumer('consumer-a', 150),
        runConsumer('consumer-b', 165),
      ]);

      const winnerResult = winner === 'consumer-a' ? first.result : second.result;
      const loserResult = winner === 'consumer-a' ? second.result : first.result;

      expect(winnerResult.claimed).toBe(true);
      expect(winnerResult.decision).toEqual({
        kind: 'dispatch',
        pin: { ...basePin },
        providerScope: { ...baseScope },
        nextAttempt: 2,
        nextEligibleAtMs: 150,
      });

      expect(loserResult.claimed).toBe(false);
      expect(loserResult.decision).toEqual({
        kind: 'already_advanced',
        expectedAttempt: 2,
        currentAttempts: 2,
      });

      expect(fixture.dispatches).toHaveLength(1);
      expect(fixture.dispatches[0]).toMatchObject({
        runId: 'run-1',
        consumerId: winner,
        attempt: 2,
        nextEligibleAtMs: 150,
      });

      // Reloading the advanced checkpoint suppresses a duplicate dispatch.
      const reloaded = fixture.readSnapshot(key);
      expect(reloaded.currentCheckpoint.attempts).toBe(2);
      expect(evaluateSnapshot(reloaded, 2, 200)).toEqual({
        kind: 'already_advanced',
        expectedAttempt: 2,
        currentAttempts: 2,
      });
      expect(fixture.compareAndClaim(key, 'consumer-reloaded', 2, 200)).toEqual({
        claimed: false,
        decision: {
          kind: 'already_advanced',
          expectedAttempt: 2,
          currentAttempts: 2,
        },
        consumerId: 'consumer-reloaded',
      });
      expect(fixture.dispatches).toHaveLength(1);
    },
  );

  it.each([
    {
      name: 'cancellation',
      mutate: (state: StoredRetryState) => {
        state.cancelled = true;
      },
      claimNowMs: 150,
      expectedDecision: { kind: 'cancelled' } as const,
    },
    {
      name: 'breaker opening',
      mutate: (state: StoredRetryState) => {
        state.currentBreaker.failures.push({
          attemptId: 'attempt-3',
          ...baseScope,
          sequence: 3,
        });
      },
      claimNowMs: 150,
      expectedDecision: { kind: 'breaker_open' } as const,
    },
    {
      name: 'exhausted deadline',
      mutate: () => {
        // No state mutation; the clock reaches the deadline before claim.
      },
      claimNowMs: 1000,
      expectedDecision: { kind: 'exhausted', reason: 'deadline' } as const,
    },
    {
      name: 'unknown side effect',
      mutate: (state: StoredRetryState) => {
        state.currentCheckpoint.failure = { kind: 'unknown_side_effect' };
      },
      claimNowMs: 150,
      expectedDecision: { kind: 'unknown_side_effect' } as const,
    },
  ])(
    'suppresses claim on $name between observation and claim by rerunning against fresh facts',
    ({ mutate, claimNowMs, expectedDecision }) => {
      const fixture = new SharedCheckpointFixture();
      const key = makeKey('run-fresh-facts');
      fixture.seed(makeSeedState('run-fresh-facts'));

      // Initial observation at due time reports dispatch.
      const observedSnapshot = fixture.readSnapshot(key);
      expect(evaluateSnapshot(observedSnapshot, 2, 150)).toEqual({
        kind: 'dispatch',
        pin: { ...basePin },
        providerScope: { ...baseScope },
        nextAttempt: 2,
        nextEligibleAtMs: 150,
      });

      // State changes before the consumer claims.
      fixture.update(key, mutate);

      const claimResult = fixture.compareAndClaim(key, 'consumer-a', 2, claimNowMs);
      expect(claimResult).toEqual({
        claimed: false,
        decision: expectedDecision,
        consumerId: 'consumer-a',
      });
      expect(fixture.readSnapshot(key).currentCheckpoint.attempts).toBe(1);
      expect(fixture.dispatches).toHaveLength(0);
    },
  );

  it('isolates independent runs that share the same stage name', () => {
    const fixture = new SharedCheckpointFixture();
    const run1Key = makeKey('run-1', basePin);
    const run2Key = makeKey('run-2', basePin);

    fixture.seed(makeSeedState('run-1', basePin));
    fixture.seed(makeSeedState('run-2', basePin));

    const run1First = fixture.compareAndClaim(run1Key, 'consumer-a', 2, 150);
    const run1Duplicate = fixture.compareAndClaim(run1Key, 'consumer-b', 2, 155);
    const run2First = fixture.compareAndClaim(run2Key, 'consumer-b', 2, 155);

    expect(run1First.claimed).toBe(true);
    expect(run1Duplicate).toEqual({
      claimed: false,
      decision: {
        kind: 'already_advanced',
        expectedAttempt: 2,
        currentAttempts: 2,
      },
      consumerId: 'consumer-b',
    });
    expect(run2First.claimed).toBe(true);

    expect(fixture.dispatches).toHaveLength(2);
    expect(fixture.dispatches.map((entry) => entry.runId)).toEqual(['run-1', 'run-2']);
    expect(fixture.readSnapshot(run1Key).currentCheckpoint.attempts).toBe(2);
    expect(fixture.readSnapshot(run2Key).currentCheckpoint.attempts).toBe(2);
  });

  it('keeps eligibility time unchanged across repeated early wakeups before claiming at due time', () => {
    const fixture = new SharedCheckpointFixture();
    const key = makeKey('run-early-wakeups');
    fixture.seed(makeSeedState('run-early-wakeups'));

    for (const nowMs of [100, 115, 130, 149]) {
      const result = fixture.compareAndClaim(key, 'consumer-a', 2, nowMs);
      expect(result).toEqual({
        claimed: false,
        decision: {
          kind: 'not_due',
          nextEligibleAtMs: 150,
          nextAttempt: 2,
        },
        consumerId: 'consumer-a',
      });
    }

    expect(fixture.readSnapshot(key).currentCheckpoint.attempts).toBe(1);
    expect(fixture.dispatches).toHaveLength(0);

    const dueResult = fixture.compareAndClaim(key, 'consumer-b', 2, 150);
    expect(dueResult).toEqual({
      claimed: true,
      decision: {
        kind: 'dispatch',
        pin: { ...basePin },
        providerScope: { ...baseScope },
        nextAttempt: 2,
        nextEligibleAtMs: 150,
      },
      consumerId: 'consumer-b',
    });
    expect(fixture.dispatches).toHaveLength(1);
  });
});
