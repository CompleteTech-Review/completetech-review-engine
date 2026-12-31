import { describe, expect, it } from 'vitest';
import {
  decideStageRetry,
  type StageFailure,
  type StageRetryDecision,
  type StageRetryInput,
} from '../src/stage-retry-policy.js';
import {
  decideStageRetryWakeup,
  type StageRetryWakeupDecision,
  type StageRetryWakeupInput,
} from '../src/stage-retry-wakeup.js';

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const basePin = { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' };
const baseScope = { tenantId: 'tenant-a', providerRevision: 'provider-revision-7' };

function makeBreakerFailures(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    attemptId: `attempt-${index + 1}`,
    ...baseScope,
    sequence: index + 1,
  }));
}

function makeRetryInput(overrides: Partial<StageRetryInput> = {}): StageRetryInput {
  return {
    pin: { ...basePin },
    checkpoint: {
      pin: { ...basePin },
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: 5 },
    },
    maxAttempts: 3,
    deadlineMs: 10,
    nowMs: 0,
    ...overrides,
  };
}

function makeWakeupInput(overrides: Partial<StageRetryWakeupInput> = {}): StageRetryWakeupInput {
  return {
    recorded: {
      retry: makeRetryInput(),
      breaker: {
        ...baseScope,
        threshold: 3,
        failures: makeBreakerFailures(1),
      },
    },
    pin: { ...basePin },
    expectedAttempt: 2,
    providerScope: { ...baseScope },
    currentCheckpoint: {
      pin: { ...basePin },
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: 5 },
    },
    currentBreaker: {
      ...baseScope,
      threshold: 3,
      failures: makeBreakerFailures(1),
    },
    cancelled: false,
    nowMs: 5,
    ...overrides,
  };
}

/**
 * Independent BigInt arithmetic oracle for stage retry scheduling.
 * Evaluates exact integer sums without IEEE-754 float64 rounding or overflow.
 */
function oracleStageRetry(input: StageRetryInput): StageRetryDecision {
  const { failure, attempts } = input.checkpoint;
  if (failure.kind !== 'transient' && failure.kind !== 'rate_limited') {
    return { kind: failure.kind };
  }
  const attemptsBig = BigInt(attempts);
  const maxAttemptsBig = BigInt(input.maxAttempts);
  if (attemptsBig >= maxAttemptsBig) {
    return { kind: 'exhausted', reason: 'attempts' };
  }
  const nowBig = BigInt(input.nowMs);
  const delayBig = BigInt(failure.retryDelayMs);
  const deadlineBig = BigInt(input.deadlineMs);
  if (nowBig >= deadlineBig || nowBig + delayBig >= deadlineBig) {
    return { kind: 'exhausted', reason: 'deadline' };
  }
  return {
    kind: 'retry',
    nextEligibleAtMs: Number(nowBig + delayBig),
    nextAttempt: Number(attemptsBig + 1n),
  };
}

function distinctFailureCount(breaker: StageRetryWakeupInput['currentBreaker']): number {
  return new Set(breaker.failures.map((failure) => failure.attemptId)).size;
}

/**
 * Independent BigInt arithmetic oracle for wakeup dispatch eligibility.
 */
function oracleStageRetryWakeup(input: StageRetryWakeupInput): StageRetryWakeupDecision {
  const recordedRetry = oracleStageRetry(input.recorded.retry);
  const recordedDecision =
    recordedRetry.kind === 'retry' &&
    distinctFailureCount(input.recorded.breaker) >= input.recorded.breaker.threshold
      ? ({ kind: 'breaker_open' } as const)
      : recordedRetry;

  if (
    input.currentCheckpoint.failure.kind === 'unknown_side_effect' ||
    recordedDecision.kind === 'unknown_side_effect'
  ) {
    return { kind: 'unknown_side_effect' };
  }
  if (recordedDecision.kind !== 'retry') {
    return recordedDecision;
  }
  if (input.currentCheckpoint.failure.kind === 'permanent') {
    return { kind: 'permanent' };
  }
  if (input.cancelled || input.currentCheckpoint.failure.kind === 'cancelled') {
    return { kind: 'cancelled' };
  }
  const recordedAttempts = BigInt(input.recorded.retry.checkpoint.attempts);
  const currentAttempts = BigInt(input.currentCheckpoint.attempts);
  if (currentAttempts > recordedAttempts) {
    return {
      kind: 'already_advanced',
      expectedAttempt: recordedDecision.nextAttempt,
      currentAttempts: input.currentCheckpoint.attempts,
    };
  }
  const nowBig = BigInt(input.nowMs);
  const deadlineBig = BigInt(input.recorded.retry.deadlineMs);
  if (nowBig >= deadlineBig) {
    return { kind: 'exhausted', reason: 'deadline' };
  }
  if (distinctFailureCount(input.currentBreaker) >= input.currentBreaker.threshold) {
    return { kind: 'breaker_open' };
  }
  const eligibleBig = BigInt(recordedDecision.nextEligibleAtMs);
  if (nowBig < eligibleBig) {
    return {
      kind: 'not_due',
      nextEligibleAtMs: recordedDecision.nextEligibleAtMs,
      nextAttempt: recordedDecision.nextAttempt,
    };
  }
  return {
    kind: 'dispatch',
    pin: { ...input.pin },
    providerScope: { ...input.providerScope },
    nextAttempt: recordedDecision.nextAttempt,
    nextEligibleAtMs: recordedDecision.nextEligibleAtMs,
  };
}

describe('retry and wakeup clock limits', () => {
  const retryKinds: Array<'transient' | 'rate_limited'> = ['transient', 'rate_limited'];

  describe('translated synthetic timelines near zero and MAX_SAFE_INTEGER', () => {
    const timelineOffsets = [0, 1, MAX_SAFE - 10];
    const delays = [0, 1, 5, 9, 10, 11, MAX_SAFE];

    it('matches the BigInt oracle across retry kinds and delays', () => {
      for (const offset of timelineOffsets) {
        const deadlineMs = offset + 10;
        for (const kind of retryKinds) {
          for (const retryDelayMs of delays) {
            const failure: StageFailure = { kind, retryDelayMs };
            const retryInput = makeRetryInput({
              nowMs: offset,
              deadlineMs,
              checkpoint: { pin: { ...basePin }, attempts: 1, failure },
            });
            const expectedRetry = oracleStageRetry(retryInput);
            const actualRetry = decideStageRetry(retryInput);
            expect(actualRetry).toEqual(expectedRetry);

            const baselineRetry = oracleStageRetry(
              makeRetryInput({
                nowMs: 0,
                deadlineMs: 10,
                checkpoint: { pin: { ...basePin }, attempts: 1, failure },
              }),
            );
            if (baselineRetry.kind === 'retry') {
              expect(actualRetry).toEqual({
                kind: 'retry',
                nextEligibleAtMs: baselineRetry.nextEligibleAtMs + offset,
                nextAttempt: baselineRetry.nextAttempt,
              });
            } else {
              expect(actualRetry).toEqual(baselineRetry);
            }

            const pollOffsets =
              expectedRetry.kind === 'retry'
                ? [
                    offset,
                    expectedRetry.nextEligibleAtMs - 1,
                    expectedRetry.nextEligibleAtMs,
                    deadlineMs - 1,
                    deadlineMs,
                  ]
                : [offset, deadlineMs - 1, deadlineMs];

            for (const pollNowMs of pollOffsets) {
              if (pollNowMs < offset || pollNowMs > MAX_SAFE) continue;
              const wakeupInput = makeWakeupInput({
                recorded: {
                  retry: retryInput,
                  breaker: {
                    ...baseScope,
                    threshold: 3,
                    failures: makeBreakerFailures(1),
                  },
                },
                currentCheckpoint: { pin: { ...basePin }, attempts: 1, failure },
                nowMs: pollNowMs,
              });
              expect(decideStageRetryWakeup(wakeupInput)).toEqual(
                oracleStageRetryWakeup(wakeupInput),
              );
            }
          }
        }
      }
    });

    it('handles delay equal to remaining time and addition beyond representable time', () => {
      for (const kind of retryKinds) {
        const tightWindow = [
          { nowMs: 0, deadlineMs: 1, retryDelayMs: 1 },
          { nowMs: MAX_SAFE - 1, deadlineMs: MAX_SAFE, retryDelayMs: 1 },
          { nowMs: MAX_SAFE - 1, deadlineMs: MAX_SAFE, retryDelayMs: 2 },
          { nowMs: MAX_SAFE - 10, deadlineMs: MAX_SAFE, retryDelayMs: 10 },
          { nowMs: MAX_SAFE - 10, deadlineMs: MAX_SAFE, retryDelayMs: 11 },
          { nowMs: MAX_SAFE - 10, deadlineMs: MAX_SAFE, retryDelayMs: MAX_SAFE },
          { nowMs: MAX_SAFE, deadlineMs: MAX_SAFE, retryDelayMs: 0 },
          { nowMs: MAX_SAFE, deadlineMs: MAX_SAFE, retryDelayMs: 1 },
        ];
        for (const { nowMs, deadlineMs, retryDelayMs } of tightWindow) {
          const failure: StageFailure = { kind, retryDelayMs };
          const retryInput = makeRetryInput({
            nowMs,
            deadlineMs,
            checkpoint: { pin: { ...basePin }, attempts: 1, failure },
          });
          expect(decideStageRetry(retryInput)).toEqual({ kind: 'exhausted', reason: 'deadline' });
          expect(decideStageRetry(retryInput)).toEqual(oracleStageRetry(retryInput));

          const wakeupInput = makeWakeupInput({
            recorded: {
              retry: retryInput,
              breaker: { ...baseScope, threshold: 3, failures: [] },
            },
            currentCheckpoint: { pin: { ...basePin }, attempts: 1, failure },
            currentBreaker: { ...baseScope, threshold: 3, failures: [] },
            nowMs,
          });
          expect(decideStageRetryWakeup(wakeupInput)).toEqual({
            kind: 'exhausted',
            reason: 'deadline',
          });
        }
      }
    });

    it('polls just before and at eligibility without shifting nextEligibleAtMs near MAX_SAFE_INTEGER', () => {
      const startMs = MAX_SAFE - 3;
      const deadlineMs = MAX_SAFE;
      const delayMs = 2;
      const eligibleAtMs = startMs + delayMs; // MAX_SAFE - 1

      for (const kind of retryKinds) {
        const failure: StageFailure = { kind, retryDelayMs: delayMs };
        const base = makeWakeupInput({
          recorded: {
            retry: makeRetryInput({
              nowMs: startMs,
              deadlineMs,
              checkpoint: { pin: { ...basePin }, attempts: 1, failure },
            }),
            breaker: { ...baseScope, threshold: 3, failures: [] },
          },
          currentCheckpoint: { pin: { ...basePin }, attempts: 1, failure },
          currentBreaker: { ...baseScope, threshold: 3, failures: [] },
        });

        expect(decideStageRetryWakeup({ ...base, nowMs: startMs })).toEqual({
          kind: 'not_due',
          nextEligibleAtMs: eligibleAtMs,
          nextAttempt: 2,
        });
        expect(decideStageRetryWakeup({ ...base, nowMs: eligibleAtMs - 1 })).toEqual({
          kind: 'not_due',
          nextEligibleAtMs: eligibleAtMs,
          nextAttempt: 2,
        });
        expect(decideStageRetryWakeup({ ...base, nowMs: eligibleAtMs })).toEqual({
          kind: 'dispatch',
          pin: { ...basePin },
          providerScope: { ...baseScope },
          nextAttempt: 2,
          nextEligibleAtMs: eligibleAtMs,
        });
        expect(decideStageRetryWakeup({ ...base, nowMs: deadlineMs })).toEqual({
          kind: 'exhausted',
          reason: 'deadline',
        });
      }
    });
  });

  describe('final allowed attempt at small and safe-integer ceilings', () => {
    it('allows the final retry attempt and exhausts at maxAttempts including MAX_SAFE_INTEGER', () => {
      const cases = [
        { maxAttempts: 3, attempts: 2, nowMs: 0, deadlineMs: 10, retryDelayMs: 5 },
        {
          maxAttempts: MAX_SAFE,
          attempts: MAX_SAFE - 1,
          nowMs: MAX_SAFE - 2,
          deadlineMs: MAX_SAFE,
          retryDelayMs: 1,
        },
      ];

      for (const { maxAttempts, attempts, nowMs, deadlineMs, retryDelayMs } of cases) {
        const failure: StageFailure = { kind: 'transient', retryDelayMs };
        const allowedRetry = makeRetryInput({
          maxAttempts,
          nowMs,
          deadlineMs,
          checkpoint: { pin: { ...basePin }, attempts, failure },
        });
        expect(decideStageRetry(allowedRetry)).toEqual({
          kind: 'retry',
          nextEligibleAtMs: nowMs + retryDelayMs,
          nextAttempt: maxAttempts,
        });

        const allowedWakeup = makeWakeupInput({
          recorded: {
            retry: allowedRetry,
            breaker: { ...baseScope, threshold: 3, failures: [] },
          },
          expectedAttempt: maxAttempts,
          currentCheckpoint: { pin: { ...basePin }, attempts, failure },
          currentBreaker: { ...baseScope, threshold: 3, failures: [] },
          nowMs: nowMs + retryDelayMs,
        });
        expect(decideStageRetryWakeup(allowedWakeup)).toEqual({
          kind: 'dispatch',
          pin: { ...basePin },
          providerScope: { ...baseScope },
          nextAttempt: maxAttempts,
          nextEligibleAtMs: nowMs + retryDelayMs,
        });

        const exhaustedRetry = makeRetryInput({
          maxAttempts,
          nowMs,
          deadlineMs,
          checkpoint: { pin: { ...basePin }, attempts: maxAttempts, failure },
        });
        expect(decideStageRetry(exhaustedRetry)).toEqual({
          kind: 'exhausted',
          reason: 'attempts',
        });
      }
    });
  });

  describe('non-dispatchable checkpoints even if the breaker recovers while waiting', () => {
    it('cannot dispatch after exhaustion, cancellation, unknown side effect, or open recorded breaker', () => {
      const recoveredBreaker = { ...baseScope, threshold: 3, failures: [] };
      const openRecordedBreaker = {
        ...baseScope,
        threshold: 3,
        failures: makeBreakerFailures(3),
      };

      const scenarios: Array<{
        name: string;
        input: StageRetryWakeupInput;
        expected: StageRetryWakeupDecision;
      }> = [
        {
          name: 'recorded attempts exhaustion with recovered breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({
                maxAttempts: 3,
                nowMs: MAX_SAFE - 10,
                deadlineMs: MAX_SAFE,
                checkpoint: {
                  pin: { ...basePin },
                  attempts: 3,
                  failure: { kind: 'transient', retryDelayMs: 1 },
                },
              }),
              breaker: openRecordedBreaker,
            },
            expectedAttempt: 4,
            currentCheckpoint: {
              pin: { ...basePin },
              attempts: 3,
              failure: { kind: 'transient', retryDelayMs: 1 },
            },
            currentBreaker: recoveredBreaker,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'exhausted', reason: 'attempts' },
        },
        {
          name: 'recorded deadline exhaustion with recovered breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({
                nowMs: MAX_SAFE - 10,
                deadlineMs: MAX_SAFE,
                checkpoint: {
                  pin: { ...basePin },
                  attempts: 1,
                  failure: { kind: 'rate_limited', retryDelayMs: MAX_SAFE },
                },
              }),
              breaker: openRecordedBreaker,
            },
            currentCheckpoint: {
              pin: { ...basePin },
              attempts: 1,
              failure: { kind: 'rate_limited', retryDelayMs: MAX_SAFE },
            },
            currentBreaker: recoveredBreaker,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'exhausted', reason: 'deadline' },
        },
        {
          name: 'recorded cancellation with recovered breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({
                nowMs: MAX_SAFE - 10,
                deadlineMs: MAX_SAFE,
                checkpoint: { pin: { ...basePin }, attempts: 1, failure: { kind: 'cancelled' } },
              }),
              breaker: openRecordedBreaker,
            },
            currentCheckpoint: { pin: { ...basePin }, attempts: 1, failure: { kind: 'cancelled' } },
            currentBreaker: recoveredBreaker,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'cancelled' },
        },
        {
          name: 'wakeup cancellation with recovered breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({ nowMs: MAX_SAFE - 10, deadlineMs: MAX_SAFE }),
              breaker: { ...baseScope, threshold: 3, failures: makeBreakerFailures(2) },
            },
            currentBreaker: recoveredBreaker,
            cancelled: true,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'cancelled' },
        },
        {
          name: 'current checkpoint cancellation with recovered breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({ nowMs: MAX_SAFE - 10, deadlineMs: MAX_SAFE }),
              breaker: { ...baseScope, threshold: 3, failures: makeBreakerFailures(2) },
            },
            currentCheckpoint: { pin: { ...basePin }, attempts: 1, failure: { kind: 'cancelled' } },
            currentBreaker: recoveredBreaker,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'cancelled' },
        },
        {
          name: 'recorded unknown side effect with recovered breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({
                nowMs: MAX_SAFE - 10,
                deadlineMs: MAX_SAFE,
                checkpoint: {
                  pin: { ...basePin },
                  attempts: 1,
                  failure: { kind: 'unknown_side_effect' },
                },
              }),
              breaker: openRecordedBreaker,
            },
            currentCheckpoint: {
              pin: { ...basePin },
              attempts: 1,
              failure: { kind: 'unknown_side_effect' },
            },
            currentBreaker: recoveredBreaker,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'unknown_side_effect' },
        },
        {
          name: 'current checkpoint unknown side effect with recovered breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({ nowMs: MAX_SAFE - 10, deadlineMs: MAX_SAFE }),
              breaker: openRecordedBreaker,
            },
            currentCheckpoint: {
              pin: { ...basePin },
              attempts: 1,
              failure: { kind: 'unknown_side_effect' },
            },
            currentBreaker: recoveredBreaker,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'unknown_side_effect' },
        },
        {
          name: 'recorded open breaker with recovered current breaker',
          input: makeWakeupInput({
            recorded: {
              retry: makeRetryInput({ nowMs: MAX_SAFE - 10, deadlineMs: MAX_SAFE }),
              breaker: openRecordedBreaker,
            },
            currentBreaker: recoveredBreaker,
            nowMs: MAX_SAFE - 5,
          }),
          expected: { kind: 'breaker_open' },
        },
      ];

      for (const { name, input, expected } of scenarios) {
        const actual = decideStageRetryWakeup(input);
        expect(actual, name).toEqual(expected);
        expect(actual.kind, name).not.toBe('dispatch');
      }
    });
  });

  describe('rejection contract for invalid numeric inputs and unchanged pinned identities', () => {
    const invalidNumbers = [-1, MAX_SAFE + 1, NaN, Infinity, -Infinity, 0.5];

    it('rejects unsafe, negative, non-finite, and fractional numeric inputs in stage-retry-policy', () => {
      for (const value of invalidNumbers) {
        expect(() => decideStageRetry(makeRetryInput({ nowMs: value }))).toThrow();
        expect(() => decideStageRetry(makeRetryInput({ deadlineMs: value }))).toThrow();
        expect(() =>
          decideStageRetry(
            makeRetryInput({
              checkpoint: {
                pin: { ...basePin },
                attempts: 1,
                failure: { kind: 'transient', retryDelayMs: value },
              },
            }),
          ),
        ).toThrow();
        expect(() => decideStageRetry(makeRetryInput({ maxAttempts: value }))).toThrow();
        expect(() =>
          decideStageRetry(
            makeRetryInput({
              checkpoint: {
                pin: { ...basePin },
                attempts: value,
                failure: { kind: 'transient', retryDelayMs: 1 },
              },
            }),
          ),
        ).toThrow();
        expect(() =>
          decideStageRetry(makeRetryInput({ pin: { ...basePin, workflowVersion: value } })),
        ).toThrow();
      }
      expect(() => decideStageRetry(makeRetryInput({ maxAttempts: 0 }))).toThrow();
      expect(() =>
        decideStageRetry(
          makeRetryInput({
            checkpoint: {
              pin: { ...basePin },
              attempts: 0,
              failure: { kind: 'transient', retryDelayMs: 1 },
            },
          }),
        ),
      ).toThrow();
    });

    it('rejects unsafe, negative, non-finite, and fractional wakeup timestamps and expected attempts', () => {
      for (const value of invalidNumbers) {
        expect(() => decideStageRetryWakeup(makeWakeupInput({ nowMs: value }))).toThrow();
        expect(() => decideStageRetryWakeup(makeWakeupInput({ expectedAttempt: value }))).toThrow();
      }
      expect(() => decideStageRetryWakeup(makeWakeupInput({ expectedAttempt: 0 }))).toThrow();
    });

    it('preserves pinned identities unchanged without mutating inputs and rejects mismatches', () => {
      const input = makeWakeupInput({
        recorded: {
          retry: makeRetryInput({
            nowMs: MAX_SAFE - 10,
            deadlineMs: MAX_SAFE,
            checkpoint: {
              pin: { ...basePin },
              attempts: 1,
              failure: { kind: 'transient', retryDelayMs: 5 },
            },
          }),
          breaker: { ...baseScope, threshold: 3, failures: [] },
        },
        currentBreaker: { ...baseScope, threshold: 3, failures: [] },
        nowMs: MAX_SAFE - 5,
      });
      const snapshot = structuredClone(input);
      const decision = decideStageRetryWakeup(input);
      expect(input).toEqual(snapshot);
      expect(decision).toEqual({
        kind: 'dispatch',
        pin: { ...basePin },
        providerScope: { ...baseScope },
        nextAttempt: 2,
        nextEligibleAtMs: MAX_SAFE - 5,
      });
      if (decision.kind === 'dispatch') {
        expect(decision.pin).not.toBe(input.pin);
        expect(decision.providerScope).not.toBe(input.providerScope);
      }

      const mismatchedPins: StageRetryWakeupInput[] = [
        makeWakeupInput({ pin: { ...basePin, workflowKey: 'other' } }),
        makeWakeupInput({ pin: { ...basePin, workflowVersion: 2 } }),
        makeWakeupInput({ pin: { ...basePin, stageId: 'publish' } }),
        makeWakeupInput({
          currentCheckpoint: {
            pin: { ...basePin, stageId: 'publish' },
            attempts: 1,
            failure: { kind: 'transient', retryDelayMs: 5 },
          },
        }),
        makeWakeupInput({ providerScope: { ...baseScope, tenantId: 'other-tenant' } }),
        makeWakeupInput({ providerScope: { ...baseScope, providerRevision: 'other-rev' } }),
      ];
      for (const candidate of mismatchedPins) {
        expect(() => decideStageRetryWakeup(candidate)).toThrow();
      }
    });
  });
});
