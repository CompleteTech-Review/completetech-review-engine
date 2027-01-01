import type { RetrySource } from './retry-policy-validation.js';

/** Offline comparison of explicit retry start windows relative to a shared start. */
export const RETRY_JITTER_SYNCHRONIZATION_VERSION = '1.0.0';
const LIMIT = 1_000;

interface RetryWindow {
  readonly earliestOffsetMs: number;
  readonly latestOffsetMs: number;
  readonly source: RetrySource;
}

export interface RetrySynchronizationOperation {
  readonly groupId: string;
  readonly startId: string;
  readonly operationId: string;
  /** Includes the initial execution (attempt 1). */
  readonly maxAttempts: number;
  /** Only retries still eligible after caller-side cancellation. */
  readonly retries: readonly (RetryWindow & { readonly attempt: number })[];
}

export interface RetrySynchronizationSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly operations: readonly RetrySynchronizationOperation[];
}

interface RetryWitness {
  readonly operationId: string;
  readonly attempt: number;
  readonly before: RetryWindow;
  readonly after: RetryWindow;
}

export interface NewlyForcedRetryPair {
  readonly groupId: string;
  readonly startId: string;
  readonly offsetMs: number;
  readonly previousTiming: 'disjoint' | 'possible-overlap';
  readonly left: RetryWitness;
  readonly right: RetryWitness;
}

export interface RetrySynchronizationResult {
  readonly version: typeof RETRY_JITTER_SYNCHRONIZATION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly possibleOverlapCount: number;
  readonly newlyForcedCount: number;
  readonly newlyForced: readonly NewlyForcedRetryPair[];
  readonly truncated: boolean;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

const record = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const offset = (value: number) => Number.isSafeInteger(value) && value >= 0;

function copyWindow(window: RetryWindow, snapshot: RetrySynchronizationSnapshot): RetryWindow {
  const { earliestOffsetMs, latestOffsetMs, source } = window;
  if (
    !offset(earliestOffsetMs) ||
    !offset(latestOffsetMs) ||
    earliestOffsetMs > latestOffsetMs ||
    !record(source)
  )
    invalid();

  const { repository, revision, path, line } = source;
  if (
    repository !== snapshot.repository ||
    revision !== snapshot.revision ||
    typeof path !== 'string' ||
    path.length > 512 ||
    !/^[A-Za-z0-9_./-]+$/.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..') ||
    !Number.isSafeInteger(line) ||
    line < 1
  )
    invalid();
  return { earliestOffsetMs, latestOffsetMs, source: { repository, revision, path, line } };
}

interface IndexedOperation {
  readonly groupId: string;
  readonly startId: string;
  readonly operationId: string;
  readonly retries: Map<number, RetryWindow>;
}

function indexSnapshot(snapshot: RetrySynchronizationSnapshot): Map<string, IndexedOperation> {
  if (
    !record(snapshot) ||
    !identifier(snapshot.repository) ||
    !identifier(snapshot.revision) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.operations) ||
    snapshot.operations.length > LIMIT
  )
    invalid();

  const operations = new Map<string, IndexedOperation>();
  let total = 0;
  for (const operation of snapshot.operations) {
    if (!record(operation)) invalid();
    const { groupId, startId, operationId, maxAttempts, retries } = operation;
    if (
      !identifier(groupId) ||
      !identifier(startId) ||
      !identifier(operationId) ||
      !Number.isSafeInteger(maxAttempts) ||
      maxAttempts < 1 ||
      !Array.isArray(retries) ||
      retries.length > LIMIT - total
    )
      invalid();
    total += retries.length;
    const key = JSON.stringify([groupId, startId, operationId]);
    if (operations.has(key)) invalid();

    const windows = new Map<number, RetryWindow>();
    for (const retry of retries) {
      if (
        !record(retry) ||
        !Number.isSafeInteger(retry.attempt) ||
        retry.attempt < 2 ||
        retry.attempt > maxAttempts ||
        windows.has(retry.attempt)
      )
        invalid();
      windows.set(retry.attempt, copyWindow(retry, snapshot));
    }
    operations.set(key, { groupId, startId, operationId, retries: windows });
  }
  return operations;
}

// Compare only retained attempt numbers, even when the ceiling changes.
function* comparablePairs(
  before: ReadonlyMap<string, IndexedOperation>,
  after: ReadonlyMap<string, IndexedOperation>,
) {
  const groups = new Map<string, RetryWitness[]>();
  for (const key of [...after.keys()].sort()) {
    const previous = before.get(key);
    if (!previous) continue;
    const { groupId, startId, operationId, retries } = after.get(key)!;
    const groupKey = JSON.stringify([groupId, startId]);
    const peers = groups.get(groupKey) ?? [];
    const current: RetryWitness[] = [];
    for (const [attempt, window] of [...retries].sort(([a], [b]) => a - b)) {
      const prior = previous.retries.get(attempt);
      if (!prior) continue;
      const right = { operationId, attempt, before: prior, after: window };
      for (const left of peers) yield { groupId, startId, left, right };
      current.push(right);
    }
    // Delay insertion until the whole operation has been compared to other callers.
    peers.push(...current);
    groups.set(groupKey, peers);
  }
}

function timing(a: RetryWindow, b: RetryWindow) {
  if (a.latestOffsetMs < b.earliestOffsetMs || b.latestOffsetMs < a.earliestOffsetMs)
    return 'disjoint';
  // Two intersecting intervals force equality only when both are singletons.
  return a.earliestOffsetMs === a.latestOffsetMs && b.earliestOffsetMs === b.latestOffsetMs
    ? 'forced'
    : 'possible-overlap';
}

/** The caller binds both inventories, shared starts and retry sources to the reviewed revisions. */
export function compareRetryJitterSynchronization(input: {
  readonly before: RetrySynchronizationSnapshot;
  readonly after: RetrySynchronizationSnapshot;
}): RetrySynchronizationResult {
  if (!record(input)) invalid();
  const before = indexSnapshot(input.before);
  const after = indexSnapshot(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision
  )
    invalid();

  const complete = input.before.complete && input.after.complete;
  const newlyForced: NewlyForcedRetryPair[] = [];
  let newlyForcedCount = 0;
  let possibleOverlapCount = 0;

  if (complete) {
    for (const pair of comparablePairs(before, after)) {
      const { left, right } = pair;
      const now = timing(left.after, right.after);
      if (now === 'possible-overlap') possibleOverlapCount++;
      if (now !== 'forced') continue;
      const previousTiming = timing(left.before, right.before);
      if (previousTiming === 'forced') continue;
      newlyForcedCount++;
      if (newlyForced.length < LIMIT) {
        newlyForced.push({ ...pair, offsetMs: right.after.earliestOffsetMs, previousTiming });
      }
    }
  }
  return {
    version: RETRY_JITTER_SYNCHRONIZATION_VERSION,
    evidenceLevel: 'static_tool',
    status: complete ? 'complete' : 'inconclusive',
    possibleOverlapCount,
    newlyForcedCount,
    newlyForced,
    truncated: newlyForcedCount > newlyForced.length,
  };
}
