/** Identity supplied by the interpreter for the immutable workflow stage. */
export interface StagePin {
  workflowKey: string;
  workflowVersion: number;
  stageId: string;
}

export type StageFailure =
  | { kind: 'transient' | 'rate_limited'; retryDelayMs: number }
  | { kind: 'permanent' | 'cancelled' | 'unknown_side_effect' };

export interface StageRetryInput {
  pin: StagePin;
  checkpoint: { pin: StagePin; attempts: number; failure: StageFailure };
  maxAttempts: number;
  deadlineMs: number;
  nowMs: number;
}

export type StageRetryDecision =
  | { kind: 'retry'; nextEligibleAtMs: number; nextAttempt: number }
  | { kind: 'exhausted'; reason: 'attempts' | 'deadline' }
  | { kind: 'permanent' | 'cancelled' | 'unknown_side_effect' };

function nonnegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function validPin(pin: StagePin): boolean {
  return (
    pin !== null &&
    pin !== undefined &&
    typeof pin.workflowKey === 'string' &&
    pin.workflowKey.length > 0 &&
    typeof pin.stageId === 'string' &&
    pin.stageId.length > 0 &&
    Number.isSafeInteger(pin.workflowVersion) &&
    pin.workflowVersion > 0
  );
}

/** Pure classification of one recorded failed attempt. Times are epoch milliseconds. */
export function decideStageRetry(input: StageRetryInput): StageRetryDecision {
  const { pin, checkpoint, maxAttempts, deadlineMs, nowMs } = input;
  if (
    !checkpoint ||
    !validPin(pin) ||
    !validPin(checkpoint.pin) ||
    pin.workflowKey !== checkpoint.pin.workflowKey ||
    pin.workflowVersion !== checkpoint.pin.workflowVersion ||
    pin.stageId !== checkpoint.pin.stageId ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1 ||
    !Number.isSafeInteger(checkpoint.attempts) ||
    checkpoint.attempts < 1 ||
    checkpoint.attempts > maxAttempts ||
    !nonnegativeInteger(deadlineMs) ||
    !nonnegativeInteger(nowMs)
  ) {
    throw new Error('Invalid stage retry input');
  }
  const failure = checkpoint.failure;
  if (!failure) throw new Error('Invalid stage failure');
  switch (failure.kind) {
    case 'permanent':
    case 'cancelled':
    case 'unknown_side_effect':
      return { kind: failure.kind };
    case 'transient':
    case 'rate_limited':
      if (!nonnegativeInteger(failure.retryDelayMs)) throw new Error('Invalid retry delay');
      if (checkpoint.attempts >= maxAttempts) return { kind: 'exhausted', reason: 'attempts' };
      if (nowMs >= deadlineMs || failure.retryDelayMs >= deadlineMs - nowMs) {
        return { kind: 'exhausted', reason: 'deadline' };
      }
      return {
        kind: 'retry',
        nextEligibleAtMs: nowMs + failure.retryDelayMs,
        nextAttempt: checkpoint.attempts + 1,
      };
    default:
      throw new Error('Invalid stage failure');
  }
}
