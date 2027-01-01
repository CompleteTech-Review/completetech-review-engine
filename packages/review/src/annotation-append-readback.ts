import { AGGREGATE_CHECK_NAME, type CheckRunAnnotation, type CheckRunRecord } from './check-run.js';

const RUN_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SHA = /^[0-9a-f]{40}$/;
const VALID_LEVELS = new Set<string>(['notice', 'warning', 'failure']);

/** The original annotation append intent captured before an uncertain write. */
export interface AnnotationAppendIntent {
  readonly runId: string;
  readonly headSha: string;
  readonly checkRunId: number;
  readonly name: string;
  readonly externalId: string;
  readonly annotations: readonly CheckRunAnnotation[];
}

/** A complete annotation inventory snapshot bound to one check run and head SHA. */
export interface AnnotationInventory {
  readonly complete: boolean;
  readonly checkRunId: number;
  readonly headSha: string;
  readonly runId?: string;
  readonly name?: string;
  readonly externalId?: string;
  readonly expectedCount?: number;
  readonly annotations: readonly CheckRunAnnotation[];
}

export interface AnnotationAppendReadbackInput {
  readonly intent: AnnotationAppendIntent;
  readonly check: CheckRunRecord;
  readonly prior: AnnotationInventory;
  readonly readback: AnnotationInventory;
}

export type AnnotationAppendReadbackUnresolvedReason =
  | 'invalid_input'
  | 'invalid_intent'
  | 'ambiguous_identity'
  | 'incomplete_read'
  | 'invalid_annotation'
  | 'partial_batch'
  | 'conflicting_extras'
  | 'inventory_mismatch';

interface AnnotationAppendReadbackBase {
  readonly runId: string | undefined;
  readonly headSha: string | undefined;
  readonly checkRunId: number | undefined;
  readonly externalId: string | undefined;
  readonly priorCount: number;
  readonly intentCount: number;
  readonly expectedCount: number;
  readonly observedCount: number;
  readonly missingCount: number;
  readonly extraCount: number;
}

export type AnnotationAppendReadbackDecision =
  | Readonly<
      AnnotationAppendReadbackBase & {
        readonly status: 'append_present';
        readonly reason: 'exact_inventory_match';
        readonly runId: string;
        readonly headSha: string;
        readonly checkRunId: number;
        readonly externalId: string;
      }
    >
  | Readonly<
      AnnotationAppendReadbackBase & {
        readonly status: 'unresolved';
        readonly reason: AnnotationAppendReadbackUnresolvedReason;
      }
    >;

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafeRunId(value: unknown): value is string {
  return typeof value === 'string' && RUN_ID.test(value) && value !== '.' && value !== '..';
}

function isSha(value: unknown): value is string {
  return typeof value === 'string' && SHA.test(value);
}

function isMatchingDetailsUrl(detailsUrl: unknown, runId: string): boolean {
  if (typeof detailsUrl !== 'string' || detailsUrl.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(detailsUrl);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !parsed.hash &&
    parsed.pathname === `/dashboard/runs/${runId}`
  );
}

function unresolved(
  reason: AnnotationAppendReadbackUnresolvedReason,
  counts: Partial<AnnotationAppendReadbackBase> = {},
): AnnotationAppendReadbackDecision {
  return Object.freeze({
    status: 'unresolved',
    reason,
    runId: counts.runId,
    headSha: counts.headSha,
    checkRunId: counts.checkRunId,
    externalId: counts.externalId,
    priorCount: counts.priorCount ?? 0,
    intentCount: counts.intentCount ?? 0,
    expectedCount: counts.expectedCount ?? 0,
    observedCount: counts.observedCount ?? 0,
    missingCount: counts.missingCount ?? 0,
    extraCount: counts.extraCount ?? 0,
  });
}

function snapshotAnnotationKey(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let path: unknown;
  let startLine: unknown;
  let endLine: unknown;
  let level: unknown;
  let message: unknown;
  try {
    const entry = raw as Record<string, unknown>;
    path = entry.path;
    startLine = entry.start_line;
    endLine = entry.end_line;
    level = entry.annotation_level;
    message = entry.message;
  } catch {
    return null;
  }
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    !isPositiveSafeInt(startLine) ||
    !isPositiveSafeInt(endLine) ||
    endLine < startLine ||
    typeof level !== 'string' ||
    !VALID_LEVELS.has(level) ||
    typeof message !== 'string'
  ) {
    return null;
  }
  return JSON.stringify([path, startLine, endLine, level, message]);
}

function buildMultiset(items: readonly unknown[]): Map<string, number> | null {
  const counts = new Map<string, number>();
  for (let index = 0; index < items.length; index += 1) {
    let item: unknown;
    try {
      item = items[index];
    } catch {
      return null;
    }
    const key = snapshotAnnotationKey(item);
    if (key === null) return null;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function mergeMultisets(
  left: ReadonlyMap<string, number>,
  right: ReadonlyMap<string, number>,
): Map<string, number> {
  const merged = new Map<string, number>(left);
  for (const [key, count] of right) {
    merged.set(key, (merged.get(key) ?? 0) + count);
  }
  return merged;
}

function isSubMultiset(
  subset: ReadonlyMap<string, number>,
  superset: ReadonlyMap<string, number>,
): boolean {
  for (const [key, count] of subset) {
    if ((superset.get(key) ?? 0) < count) return false;
  }
  return true;
}

function inventoryIdentityMatches(
  inventory: AnnotationInventory,
  expected: {
    readonly runId: string;
    readonly headSha: string;
    readonly checkRunId: number;
    readonly externalId: string;
  },
): boolean {
  if (inventory.checkRunId !== expected.checkRunId || inventory.headSha !== expected.headSha) {
    return false;
  }
  if (inventory.runId !== undefined && inventory.runId !== expected.runId) {
    return false;
  }
  if (inventory.externalId !== undefined && inventory.externalId !== expected.externalId) {
    return false;
  }
  if (inventory.name !== undefined && inventory.name !== AGGREGATE_CHECK_NAME) {
    return false;
  }
  return true;
}

/**
 * Decide offline whether an uncertain aggregate annotation append is completely
 * accounted for by an independently supplied readback.
 *
 * This function performs no I/O, never resends annotations, never updates the
 * check run, never infers absence from counts, and leaves the existing aggregate
 * lifecycle unchanged.
 */
export function reconcileAnnotationAppendReadback(
  input: AnnotationAppendReadbackInput,
): AnnotationAppendReadbackDecision {
  if (!input || typeof input !== 'object') {
    return unresolved('invalid_input');
  }

  let intent: AnnotationAppendIntent;
  let check: CheckRunRecord;
  let prior: AnnotationInventory;
  let readback: AnnotationInventory;
  try {
    intent = input.intent;
    check = input.check;
    prior = input.prior;
    readback = input.readback;
  } catch {
    return unresolved('invalid_input');
  }

  if (
    !intent ||
    typeof intent !== 'object' ||
    !check ||
    typeof check !== 'object' ||
    !prior ||
    typeof prior !== 'object' ||
    !readback ||
    typeof readback !== 'object'
  ) {
    return unresolved('invalid_input');
  }

  let runId: unknown;
  let headSha: unknown;
  let checkRunId: unknown;
  let intentName: unknown;
  let externalId: unknown;
  let intentAnnotations: unknown;
  try {
    runId = intent.runId;
    headSha = intent.headSha;
    checkRunId = intent.checkRunId;
    intentName = intent.name;
    externalId = intent.externalId;
    intentAnnotations = intent.annotations;
  } catch {
    return unresolved('invalid_intent');
  }

  if (
    !isSafeRunId(runId) ||
    !isSha(headSha) ||
    !isPositiveSafeInt(checkRunId) ||
    intentName !== AGGREGATE_CHECK_NAME ||
    externalId !== `run:${runId}` ||
    !Array.isArray(intentAnnotations) ||
    intentAnnotations.length === 0
  ) {
    return unresolved('invalid_intent');
  }

  const identity = { runId, headSha, checkRunId, externalId };

  let checkMatches: boolean;
  let priorIdentityOk: boolean;
  let readbackIdentityOk: boolean;
  let priorComplete: unknown;
  let readbackComplete: unknown;
  let priorExpectedCount: unknown;
  let readbackExpectedCount: unknown;
  let priorAnnotations: unknown;
  let readbackAnnotations: unknown;
  try {
    checkMatches =
      check.id === checkRunId &&
      check.name === AGGREGATE_CHECK_NAME &&
      check.headSha === headSha &&
      check.externalId === externalId &&
      check.status === 'in_progress' &&
      check.conclusion === null &&
      isMatchingDetailsUrl(check.detailsUrl, runId);
    priorIdentityOk = inventoryIdentityMatches(prior, identity);
    readbackIdentityOk = inventoryIdentityMatches(readback, identity);
    priorComplete = prior.complete;
    readbackComplete = readback.complete;
    priorExpectedCount = prior.expectedCount;
    readbackExpectedCount = readback.expectedCount;
    priorAnnotations = prior.annotations;
    readbackAnnotations = readback.annotations;
  } catch {
    return unresolved('ambiguous_identity', { ...identity, intentCount: intentAnnotations.length });
  }

  if (!checkMatches || !priorIdentityOk || !readbackIdentityOk) {
    return unresolved('ambiguous_identity', { ...identity, intentCount: intentAnnotations.length });
  }

  if (
    priorComplete !== true ||
    readbackComplete !== true ||
    !Array.isArray(priorAnnotations) ||
    !Array.isArray(readbackAnnotations) ||
    (priorExpectedCount !== undefined &&
      (!isNonNegativeSafeInt(priorExpectedCount) ||
        priorExpectedCount !== priorAnnotations.length)) ||
    (readbackExpectedCount !== undefined &&
      (!isNonNegativeSafeInt(readbackExpectedCount) ||
        readbackExpectedCount !== readbackAnnotations.length))
  ) {
    return unresolved('incomplete_read', {
      ...identity,
      priorCount: Array.isArray(priorAnnotations) ? priorAnnotations.length : 0,
      intentCount: intentAnnotations.length,
      expectedCount:
        (Array.isArray(priorAnnotations) ? priorAnnotations.length : 0) + intentAnnotations.length,
      observedCount: Array.isArray(readbackAnnotations) ? readbackAnnotations.length : 0,
    });
  }

  const intentCount = intentAnnotations.length;
  const priorCount = priorAnnotations.length;
  const expectedCount = priorCount + intentCount;
  const observedCount = readbackAnnotations.length;
  const baseCounts = { ...identity, priorCount, intentCount, expectedCount, observedCount };

  const intentMultiset = buildMultiset(intentAnnotations);
  if (intentMultiset === null) {
    return unresolved('invalid_intent', baseCounts);
  }

  const priorMultiset = buildMultiset(priorAnnotations);
  if (priorMultiset === null) {
    return unresolved('invalid_annotation', baseCounts);
  }

  const observedMultiset = buildMultiset(readbackAnnotations);
  if (observedMultiset === null) {
    return unresolved('invalid_annotation', baseCounts);
  }

  const expectedMultiset = mergeMultisets(priorMultiset, intentMultiset);
  let missingCount = 0;
  let extraCount = 0;

  for (const [key, expectedQty] of expectedMultiset) {
    const observedQty = observedMultiset.get(key) ?? 0;
    if (observedQty < expectedQty) {
      missingCount += expectedQty - observedQty;
    } else if (observedQty > expectedQty) {
      extraCount += observedQty - expectedQty;
    }
  }
  for (const [key, observedQty] of observedMultiset) {
    if (!expectedMultiset.has(key)) {
      extraCount += observedQty;
    }
  }

  if (missingCount === 0 && extraCount === 0) {
    return Object.freeze({
      status: 'append_present',
      reason: 'exact_inventory_match',
      runId,
      headSha,
      checkRunId,
      externalId,
      priorCount,
      intentCount,
      expectedCount,
      observedCount,
      missingCount: 0,
      extraCount: 0,
    });
  }

  if (extraCount > 0) {
    return unresolved('conflicting_extras', { ...baseCounts, missingCount, extraCount });
  }

  if (observedCount > priorCount && isSubMultiset(priorMultiset, observedMultiset)) {
    return unresolved('partial_batch', { ...baseCounts, missingCount, extraCount });
  }

  return unresolved('inventory_mismatch', { ...baseCounts, missingCount, extraCount });
}
