import {
  MAX_RUN_CACHE_OBSERVATIONS,
  reduceRunCacheObservations,
  type RunCacheObservation,
} from './run-cache-observations.js';

export const MAX_COMPLETED_INVOCATIONS = MAX_RUN_CACHE_OBSERVATIONS;
const MAX_IDENTITY_LENGTH = 256;

const ALLOWED_INPUT_KEYS = new Set(['runId', 'completedInvocationIds', 'observations']);

export type CacheObservationCoverageErrorCode =
  'invalid_input' | 'too_many_invocations' | 'mixed_run' | 'unexpected_invocation';

export class CacheObservationCoverageError extends Error {
  readonly code: CacheObservationCoverageErrorCode;

  constructor(code: CacheObservationCoverageErrorCode, message: string) {
    super(message);
    this.name = 'CacheObservationCoverageError';
    this.code = code;
  }
}

/**
 * Inputs for comparing an independently supplied bounded list of completed
 * invocation IDs for a single run against the final usage observations accepted
 * by `reduceRunCacheObservations`.
 */
export interface CacheObservationCoverageInput {
  readonly runId: string;
  readonly completedInvocationIds: readonly string[];
  readonly observations: readonly RunCacheObservation[];
}

/**
 * Internal per-run observation coverage counts.
 *
 * Missing final usage observations, reported positive cache reads, explicit
 * zero cache reads, and observations without read counters are kept separate.
 * No hit-rate denominator or ratio is computed here.
 */
export interface CacheObservationCoverageSummary {
  readonly runId: string;
  readonly completedInvocationCount: number;
  readonly duplicateCompletedInvocationCount: number;
  readonly observedInvocationCount: number;
  readonly missingObservationCount: number;
  readonly replayedObservationCount: number;
  readonly positiveCacheReadCount: number;
  readonly zeroCacheReadCount: number;
  readonly unreportedCacheReadCount: number;
  readonly reportedCacheCreationCount: number;
  readonly unreportedCacheCreationCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
}

function fail(code: CacheObservationCoverageErrorCode, message: string): never {
  throw new CacheObservationCoverageError(code, message);
}

function assertRecord(
  value: unknown,
  allowedKeys: ReadonlySet<string>,
  label: string,
): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('invalid_input', `${label} must be an object`);
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      fail('invalid_input', `${label} contains unexpected field "${key}"`);
    }
  }
  return record;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function assertIdentity(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    fail('invalid_input', `${label} must be a string`);
  }
  if (
    value.length === 0 ||
    value.length > MAX_IDENTITY_LENGTH ||
    value.trim() !== value ||
    hasControlChar(value)
  ) {
    fail(
      'invalid_input',
      `${label} must be a bounded, trimmed identity without control characters`,
    );
  }
  return value;
}

/**
 * Compare an independently supplied bounded list of completed invocation IDs
 * for one run with final usage observations validated by
 * `reduceRunCacheObservations`.
 *
 * Duplicate inventory entries are counted separately and deduplicated.
 * Identical observation replays, token validation, and conflicting duplicate
 * rejection are delegated to `reduceRunCacheObservations`. Observations whose
 * `invocationId` is absent from `completedInvocationIds` or whose `runId` does
 * not match the inventory `runId` are rejected.
 */
export function measureCacheObservationCoverage(
  input: CacheObservationCoverageInput,
): CacheObservationCoverageSummary {
  const raw = assertRecord(input, ALLOWED_INPUT_KEYS, 'input');
  const runId = assertIdentity(raw['runId'], 'runId');
  const completedInvocationIds = raw['completedInvocationIds'];

  if (!Array.isArray(completedInvocationIds)) {
    fail('invalid_input', 'completedInvocationIds must be an array');
  }
  if (completedInvocationIds.length > MAX_COMPLETED_INVOCATIONS) {
    fail(
      'too_many_invocations',
      `completedInvocationIds length ${completedInvocationIds.length} exceeds limit ${MAX_COMPLETED_INVOCATIONS}`,
    );
  }

  const completedSet = new Set<string>();
  let duplicateCompletedInvocationCount = 0;

  for (let i = 0; i < completedInvocationIds.length; i += 1) {
    const invocationId = assertIdentity(completedInvocationIds[i], `completedInvocationIds[${i}]`);
    if (completedSet.has(invocationId)) {
      duplicateCompletedInvocationCount += 1;
    } else {
      completedSet.add(invocationId);
    }
  }

  const observations = raw['observations'] as readonly RunCacheObservation[];
  const reduced = reduceRunCacheObservations(observations);

  if (reduced.runId !== null && reduced.runId !== runId) {
    fail('mixed_run', `expected runId "${runId}", received "${reduced.runId}"`);
  }

  const observedSet = new Set<string>();
  for (const item of observations) {
    if (!completedSet.has(item.invocationId)) {
      fail(
        'unexpected_invocation',
        `observation invocationId "${item.invocationId}" is not in completedInvocationIds`,
      );
    }
    observedSet.add(item.invocationId);
  }

  return {
    runId,
    completedInvocationCount: completedSet.size,
    duplicateCompletedInvocationCount,
    observedInvocationCount: reduced.invocationCount,
    missingObservationCount: completedSet.size - observedSet.size,
    replayedObservationCount: reduced.replayedCount,
    positiveCacheReadCount: reduced.positiveCacheReadCount,
    zeroCacheReadCount: reduced.zeroCacheReadCount,
    unreportedCacheReadCount: reduced.unreportedCacheReadCount,
    reportedCacheCreationCount: reduced.reportedCacheCreationCount,
    unreportedCacheCreationCount: reduced.unreportedCacheCreationCount,
    inputTokens: reduced.inputTokens,
    outputTokens: reduced.outputTokens,
    cacheReadInputTokens: reduced.cacheReadInputTokens,
    cacheCreationInputTokens: reduced.cacheCreationInputTokens,
  };
}
