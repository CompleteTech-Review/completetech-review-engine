/** Offline comparison of caller-normalized retry starts in a fixed window. */
export const RETRY_WINDOW_AMPLIFICATION_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryWindowOperation {
  readonly operationId: string;
  /** Retry start offsets from this operation's initial attempt, in milliseconds. */
  readonly retryOffsetsMs: readonly number[];
}

export interface RetryWindowSchedule {
  /** Whether every supplied retry offset is known, including jitter bounds. */
  readonly jitter: 'known' | 'unknown';
  readonly operations: readonly RetryWindowOperation[];
}

export interface RetryWindowAmplificationInput {
  readonly before: RetryWindowSchedule;
  readonly after: RetryWindowSchedule;
  readonly windowMs: number;
}

export interface RetryWindowWitness {
  /** Earliest start among windows that attain the peak. Window is [startMs, startMs + windowMs). */
  readonly startMs: number;
  readonly retryStarts: number;
  readonly operationIds: readonly string[];
}

export interface RetryWindowAmplificationResult {
  readonly validatorVersion: typeof RETRY_WINDOW_AMPLIFICATION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'increased' | 'reduced' | 'unchanged' | 'unknown';
  readonly beforePeak: number | null;
  readonly afterPeak: number | null;
  readonly beforeWitness: RetryWindowWitness | null;
  readonly afterWitness: RetryWindowWitness | null;
  readonly reason?: 'unknown-jitter';
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validateSchedule(value: unknown): asserts value is RetryWindowSchedule {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !['known', 'unknown'].includes((value as RetryWindowSchedule).jitter) ||
    !Array.isArray((value as RetryWindowSchedule).operations) ||
    (value as RetryWindowSchedule).operations.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const ids = new Set<string>();
  let totalOffsets = 0;
  for (const operation of (value as RetryWindowSchedule).operations) {
    if (
      !operation ||
      typeof operation !== 'object' ||
      Array.isArray(operation) ||
      !identifier(operation.operationId) ||
      ids.has(operation.operationId) ||
      !Array.isArray(operation.retryOffsetsMs) ||
      operation.retryOffsetsMs.length > LIMIT
    )
      throw new Error('invalid normalized input');
    ids.add(operation.operationId);
    totalOffsets += operation.retryOffsetsMs.length;
    if (totalOffsets > LIMIT) throw new Error('invalid normalized input');
    let previous = -1;
    for (const offset of operation.retryOffsetsMs) {
      if (!validDuration(offset) || offset < previous) throw new Error('invalid normalized input');
      previous = offset;
    }
  }
}

function peak(schedule: RetryWindowSchedule, windowMs: number): RetryWindowWitness {
  const starts = schedule.operations
    .flatMap((operation) =>
      operation.retryOffsetsMs.map((time, index) => ({
        time,
        operationId: operation.operationId,
        index,
      })),
    )
    .sort(
      (a, b) => a.time - b.time || a.operationId.localeCompare(b.operationId) || a.index - b.index,
    );

  let best: RetryWindowWitness = { startMs: 0, retryStarts: 0, operationIds: [] };
  let end = 0;
  for (let start = 0; start < starts.length; start++) {
    while (end < starts.length && starts[end]!.time - starts[start]!.time < windowMs) end++;
    const count = end - start;
    if (count > best.retryStarts) {
      best = {
        startMs: starts[start]!.time,
        retryStarts: count,
        operationIds: starts
          .slice(start, end)
          .map((item) => item.operationId)
          .sort(),
      };
    }
  }
  return best;
}

/** Compares worst-case retry starts in the caller-selected half-open window. */
export function compareRetryWindowAmplification(
  input: RetryWindowAmplificationInput,
): RetryWindowAmplificationResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !validDuration(input.windowMs) ||
    input.windowMs === 0
  )
    throw new Error('invalid normalized input');
  validateSchedule(input.before);
  validateSchedule(input.after);
  const beforeIds = input.before.operations.map((operation) => operation.operationId).sort();
  const afterIds = input.after.operations.map((operation) => operation.operationId).sort();
  if (beforeIds.length !== afterIds.length || beforeIds.some((id, index) => id !== afterIds[index]))
    throw new Error('invalid normalized input');
  const base = {
    validatorVersion:
      RETRY_WINDOW_AMPLIFICATION_VERSION as typeof RETRY_WINDOW_AMPLIFICATION_VERSION,
    evidenceLevel: 'static_tool' as const,
  };
  if (input.before.jitter === 'unknown' || input.after.jitter === 'unknown')
    return {
      ...base,
      status: 'unknown',
      beforePeak: null,
      afterPeak: null,
      beforeWitness: null,
      afterWitness: null,
      reason: 'unknown-jitter',
    };
  const beforeWitness = peak(input.before, input.windowMs);
  const afterWitness = peak(input.after, input.windowMs);
  return {
    ...base,
    status:
      afterWitness.retryStarts > beforeWitness.retryStarts
        ? 'increased'
        : afterWitness.retryStarts < beforeWitness.retryStarts
          ? 'reduced'
          : 'unchanged',
    beforePeak: beforeWitness.retryStarts,
    afterPeak: afterWitness.retryStarts,
    beforeWitness,
    afterWitness,
  };
}
