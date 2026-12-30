import type { WireResult } from './protocol.js';

export const MAX_RUN_CACHE_OBSERVATIONS = 1024;
const MAX_IDENTITY_LENGTH = 256;

const ALLOWED_OBSERVATION_KEYS = new Set(['runId', 'invocationId', 'usage', 'cacheUsage']);
const ALLOWED_USAGE_KEYS = new Set(['inputTokens', 'outputTokens']);
const ALLOWED_CACHE_USAGE_KEYS = new Set(['cacheReadInputTokens', 'cacheCreationInputTokens']);

export type RunCacheObservationErrorCode =
  | 'invalid_input'
  | 'too_many_observations'
  | 'mixed_run'
  | 'conflicting_duplicate'
  | 'unsafe_total'
  | 'invalid_usage';

export class RunCacheObservationError extends Error {
  readonly code: RunCacheObservationErrorCode;

  constructor(code: RunCacheObservationErrorCode, message: string) {
    super(message);
    this.name = 'RunCacheObservationError';
    this.code = code;
  }
}

/**
 * Trusted run and invocation identities paired with final completed protocol
 * usage only. Message text, prompts, and intermediate stream frames are excluded.
 */
export interface RunCacheObservation {
  readonly runId: string;
  readonly invocationId: string;
  readonly usage: WireResult['usage'];
  readonly cacheUsage?: WireResult['cacheUsage'] | undefined;
}

/**
 * Internal per-run summary of reported cache usage components.
 *
 * Unreported cache reads are tracked separately from reported zero reads so
 * callers cannot mistake missing observations for cache misses. No cache hit
 * rate denominator is computed here.
 */
export interface RunCacheObservationSummary {
  readonly runId: string | null;
  readonly invocationCount: number;
  readonly replayedCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly positiveCacheReadCount: number;
  readonly zeroCacheReadCount: number;
  readonly unreportedCacheReadCount: number;
  readonly reportedCacheCreationCount: number;
  readonly unreportedCacheCreationCount: number;
}

interface NormalizedObservation {
  readonly runId: string;
  readonly invocationId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number | undefined;
  readonly cacheCreationInputTokens: number | undefined;
}

function fail(code: RunCacheObservationErrorCode, message: string): never {
  throw new RunCacheObservationError(code, message);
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

function assertTokenCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail('invalid_usage', `${label} must be a non-negative safe integer`);
  }
  return value;
}

function safeAdd(left: number, right: number, label: string): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) {
    fail('unsafe_total', `${label} exceeds safe integer range`);
  }
  return sum;
}

function normalizeObservation(value: unknown): NormalizedObservation {
  const raw = assertRecord(value, ALLOWED_OBSERVATION_KEYS, 'observation');
  const runId = assertIdentity(raw['runId'], 'runId');
  const invocationId = assertIdentity(raw['invocationId'], 'invocationId');
  const usage = assertRecord(raw['usage'], ALLOWED_USAGE_KEYS, 'usage');
  const inputTokens = assertTokenCount(usage['inputTokens'], 'usage.inputTokens');
  const outputTokens = assertTokenCount(usage['outputTokens'], 'usage.outputTokens');

  let cacheReadInputTokens: number | undefined;
  let cacheCreationInputTokens: number | undefined;
  if (raw['cacheUsage'] !== undefined) {
    const cacheUsage = assertRecord(raw['cacheUsage'], ALLOWED_CACHE_USAGE_KEYS, 'cacheUsage');
    if (cacheUsage['cacheReadInputTokens'] !== undefined) {
      cacheReadInputTokens = assertTokenCount(
        cacheUsage['cacheReadInputTokens'],
        'cacheUsage.cacheReadInputTokens',
      );
    }
    if (cacheUsage['cacheCreationInputTokens'] !== undefined) {
      cacheCreationInputTokens = assertTokenCount(
        cacheUsage['cacheCreationInputTokens'],
        'cacheUsage.cacheCreationInputTokens',
      );
    }
  }

  const knownCacheTotal = safeAdd(
    cacheReadInputTokens ?? 0,
    cacheCreationInputTokens ?? 0,
    'cache component tokens',
  );
  if (knownCacheTotal > inputTokens) {
    fail('invalid_usage', 'cache component tokens exceed usage.inputTokens');
  }

  return {
    runId,
    invocationId,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
  };
}

function sameObservation(a: NormalizedObservation, b: NormalizedObservation): boolean {
  return (
    a.runId === b.runId &&
    a.invocationId === b.invocationId &&
    a.inputTokens === b.inputTokens &&
    a.outputTokens === b.outputTokens &&
    a.cacheReadInputTokens === b.cacheReadInputTokens &&
    a.cacheCreationInputTokens === b.cacheCreationInputTokens
  );
}

/**
 * Reduce a bounded list of completed protocol usage observations for a single run.
 *
 * Rejects mixed run identities, conflicting duplicate invocations (including
 * reported zero vs unreported components), invalid counts, unexpected non-usage
 * fields, oversized lists, and unsafe integer totals. Identical replays are
 * counted once.
 */
export function reduceRunCacheObservations(
  observations: readonly RunCacheObservation[],
): RunCacheObservationSummary {
  if (!Array.isArray(observations)) {
    fail('invalid_input', 'observations must be an array');
  }
  if (observations.length > MAX_RUN_CACHE_OBSERVATIONS) {
    fail(
      'too_many_observations',
      `observations length ${observations.length} exceeds limit ${MAX_RUN_CACHE_OBSERVATIONS}`,
    );
  }

  let runId: string | null = null;
  let replayedCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadInputTokens = 0;
  let cacheCreationInputTokens = 0;
  let positiveCacheReadCount = 0;
  let zeroCacheReadCount = 0;
  let unreportedCacheReadCount = 0;
  let reportedCacheCreationCount = 0;
  let unreportedCacheCreationCount = 0;

  const seen = new Map<string, NormalizedObservation>();

  for (const item of observations) {
    const normalized = normalizeObservation(item);
    if (runId === null) {
      runId = normalized.runId;
    } else if (normalized.runId !== runId) {
      fail('mixed_run', `expected runId "${runId}", received "${normalized.runId}"`);
    }

    const existing = seen.get(normalized.invocationId);
    if (existing !== undefined) {
      if (!sameObservation(existing, normalized)) {
        fail(
          'conflicting_duplicate',
          `conflicting observation for invocationId "${normalized.invocationId}"`,
        );
      }
      replayedCount += 1;
      continue;
    }

    seen.set(normalized.invocationId, normalized);
    inputTokens = safeAdd(inputTokens, normalized.inputTokens, 'inputTokens total');
    outputTokens = safeAdd(outputTokens, normalized.outputTokens, 'outputTokens total');

    if (normalized.cacheReadInputTokens === undefined) {
      unreportedCacheReadCount += 1;
    } else {
      cacheReadInputTokens = safeAdd(
        cacheReadInputTokens,
        normalized.cacheReadInputTokens,
        'cacheReadInputTokens total',
      );
      if (normalized.cacheReadInputTokens > 0) {
        positiveCacheReadCount += 1;
      } else {
        zeroCacheReadCount += 1;
      }
    }

    if (normalized.cacheCreationInputTokens === undefined) {
      unreportedCacheCreationCount += 1;
    } else {
      cacheCreationInputTokens = safeAdd(
        cacheCreationInputTokens,
        normalized.cacheCreationInputTokens,
        'cacheCreationInputTokens total',
      );
      reportedCacheCreationCount += 1;
    }
  }

  return {
    runId,
    invocationCount: seen.size,
    replayedCount,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    positiveCacheReadCount,
    zeroCacheReadCount,
    unreportedCacheReadCount,
    reportedCacheCreationCount,
    unreportedCacheCreationCount,
  };
}
