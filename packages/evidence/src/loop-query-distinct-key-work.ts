/** Compares caller-normalized distinct key work across batches; it does not inspect or execute code. */
export const LOOP_QUERY_DISTINCT_KEY_WORK_VERSION = '1.0.0';

export type LoopQueryReadRepeatability = 'unknown' | 'repeatable' | 'not-repeatable';
export type LoopQueryInterveningWrite = 'unknown' | 'none' | 'present';

export interface LoopQueryKeyBatch {
  /** Stable opaque identity of this batch within the workload. */
  readonly batchIdentity: string;
  /**
   * Bounded normalized opaque key identities in this batch.
   * A `null` list or a `null` entry indicates a missing key identity.
   */
  readonly keys: readonly (string | null)[] | null;
}

export interface LoopQueryDistinctKeyWorkload {
  /** Stable identity of the enclosing iteration scope, including nesting context. */
  readonly scopeIdentity: string;
  /** Stable identity of the batched read call site within its scope. */
  readonly siteIdentity: string;
  /** Caller-owned stable identity of the read operation; never inferred from query text. */
  readonly readIdentity: string;
  /** Caller-owned opaque tenant identity separating tenant workloads. */
  readonly tenantIdentity: string;
  /** Caller-owned opaque predicate identity separating predicate workloads. */
  readonly predicateIdentity: string;
  readonly file: string;
  readonly line: number;
  readonly repeatable: LoopQueryReadRepeatability;
  readonly interveningWrite: LoopQueryInterveningWrite;
  readonly batchesComplete: boolean;
  readonly batches: readonly LoopQueryKeyBatch[];
}

export interface LoopQueryDistinctKeySnapshot {
  readonly complete: boolean;
  readonly workloads: readonly LoopQueryDistinctKeyWorkload[];
}

export interface LoopQueryDistinctKeyWorkInput {
  readonly before: LoopQueryDistinctKeySnapshot;
  readonly after: LoopQueryDistinctKeySnapshot;
}

export interface LoopQueryDistinctKeyCounts {
  readonly file: string;
  readonly line: number;
  readonly batchCount: number;
  readonly distinctPerBatchWork: number;
  readonly distinctUnionWork: number;
  readonly redundantKeyWork: number;
}

export type LoopQueryDistinctKeyWorkDiagnostic =
  | {
      readonly code: 'redundant-key-work-increased';
      readonly scopeIdentity: string;
      readonly siteIdentity: string;
      readonly readIdentity: string;
      readonly tenantIdentity: string;
      readonly predicateIdentity: string;
      readonly before: LoopQueryDistinctKeyCounts;
      readonly after: LoopQueryDistinctKeyCounts;
      readonly redundantKeyWorkDelta: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const WORKLOAD_LIMIT = 1_000;
const BATCH_LIMIT = 1_000;
const KEYS_PER_BATCH_LIMIT = 1_000;
const TOTAL_KEYS_PER_WORKLOAD_LIMIT = 10_000;
const TOTAL_KEYS_LIMIT = 50_000;
const TEXT_LIMIT = 512;
const FILE_LIMIT = 1_024;
const DIAGNOSTIC_LIMIT = 1_000;

const VALID_REPEATABILITY = new Set<string>(['unknown', 'repeatable', 'not-repeatable']);
const VALID_INTERVENING_WRITE = new Set<string>(['unknown', 'none', 'present']);

interface NormalizedWorkload {
  readonly scopeIdentity: string;
  readonly siteIdentity: string;
  readonly readIdentity: string;
  readonly tenantIdentity: string;
  readonly predicateIdentity: string;
  readonly file: string;
  readonly line: number;
  readonly repeatable: LoopQueryReadRepeatability;
  readonly interveningWrite: LoopQueryInterveningWrite;
  readonly completeKeys: boolean;
  readonly batchCount: number;
  readonly distinctPerBatchWork: number;
  readonly distinctUnionWork: number;
  readonly redundantKeyWork: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, FILE_LIMIT) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function workloadKey(
  workload: Pick<
    LoopQueryDistinctKeyWorkload,
    'scopeIdentity' | 'siteIdentity' | 'readIdentity' | 'tenantIdentity' | 'predicateIdentity'
  >,
): string {
  return [
    workload.scopeIdentity,
    workload.siteIdentity,
    workload.readIdentity,
    workload.tenantIdentity,
    workload.predicateIdentity,
  ]
    .map((part) => `${part.length}:${part}`)
    .join('');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareWorkloads(left: NormalizedWorkload, right: NormalizedWorkload): number {
  return (
    compareText(left.scopeIdentity, right.scopeIdentity) ||
    compareText(left.siteIdentity, right.siteIdentity) ||
    compareText(left.readIdentity, right.readIdentity) ||
    compareText(left.tenantIdentity, right.tenantIdentity) ||
    compareText(left.predicateIdentity, right.predicateIdentity)
  );
}

function normalizeSnapshot(value: LoopQueryDistinctKeySnapshot): Map<string, NormalizedWorkload> {
  if (
    !isPlainObject(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.workloads)
  )
    throw new Error('invalid loop query distinct key work snapshot');
  if (value.workloads.length > WORKLOAD_LIMIT)
    throw new Error('oversized loop query distinct key work snapshot');

  const workloads = new Map<string, NormalizedWorkload>();
  let snapshotKeyEntries = 0;

  for (const workload of value.workloads) {
    if (
      !isPlainObject(workload) ||
      !validText(workload.scopeIdentity, TEXT_LIMIT) ||
      !validText(workload.siteIdentity, TEXT_LIMIT) ||
      !validText(workload.readIdentity, TEXT_LIMIT) ||
      !validText(workload.tenantIdentity, TEXT_LIMIT) ||
      !validText(workload.predicateIdentity, TEXT_LIMIT) ||
      !validFile(workload.file) ||
      !Number.isSafeInteger(workload.line) ||
      (workload.line as number) < 1 ||
      typeof workload.repeatable !== 'string' ||
      !VALID_REPEATABILITY.has(workload.repeatable) ||
      typeof workload.interveningWrite !== 'string' ||
      !VALID_INTERVENING_WRITE.has(workload.interveningWrite) ||
      typeof workload.batchesComplete !== 'boolean' ||
      !Array.isArray(workload.batches)
    )
      throw new Error('invalid loop query distinct key workload');
    if (workload.batches.length > BATCH_LIMIT)
      throw new Error('oversized loop query distinct key batch list');

    const key = workloadKey(workload as unknown as LoopQueryDistinctKeyWorkload);
    if (workloads.has(key)) throw new Error('duplicate loop query distinct key workload');

    const seenBatches = new Set<string>();
    const unionKeys = new Set<string>();
    let distinctPerBatchWork = 0;
    let workloadKeyEntries = 0;
    let completeKeys = workload.batchesComplete;

    for (const batch of workload.batches) {
      if (!isPlainObject(batch) || !validText(batch.batchIdentity, TEXT_LIMIT))
        throw new Error('invalid loop query distinct key batch');
      if (seenBatches.has(batch.batchIdentity))
        throw new Error('duplicate loop query distinct key batch');
      seenBatches.add(batch.batchIdentity);

      if (batch.keys === null) {
        completeKeys = false;
        continue;
      }
      if (!Array.isArray(batch.keys)) throw new Error('invalid loop query distinct key batch keys');
      if (batch.keys.length > KEYS_PER_BATCH_LIMIT)
        throw new Error('oversized loop query distinct key batch keys');

      workloadKeyEntries += batch.keys.length;
      snapshotKeyEntries += batch.keys.length;
      if (workloadKeyEntries > TOTAL_KEYS_PER_WORKLOAD_LIMIT)
        throw new Error('oversized loop query distinct key workload keys');
      if (snapshotKeyEntries > TOTAL_KEYS_LIMIT)
        throw new Error('oversized loop query distinct key snapshot keys');

      const batchDistinctKeys = new Set<string>();
      for (const lookupKey of batch.keys) {
        if (lookupKey === null) {
          completeKeys = false;
          continue;
        }
        if (!validText(lookupKey, TEXT_LIMIT))
          throw new Error('invalid loop query distinct key identity');
        batchDistinctKeys.add(lookupKey);
        unionKeys.add(lookupKey);
      }
      distinctPerBatchWork += batchDistinctKeys.size;
    }

    const distinctUnionWork = unionKeys.size;
    workloads.set(key, {
      scopeIdentity: workload.scopeIdentity,
      siteIdentity: workload.siteIdentity,
      readIdentity: workload.readIdentity,
      tenantIdentity: workload.tenantIdentity,
      predicateIdentity: workload.predicateIdentity,
      file: workload.file,
      line: workload.line as number,
      repeatable: workload.repeatable as LoopQueryReadRepeatability,
      interveningWrite: workload.interveningWrite as LoopQueryInterveningWrite,
      completeKeys,
      batchCount: workload.batches.length,
      distinctPerBatchWork,
      distinctUnionWork,
      redundantKeyWork: distinctPerBatchWork - distinctUnionWork,
    });
  }

  return workloads;
}

/**
 * Computes total distinct-per-batch work versus the distinct union for comparable
 * before and after workloads. Caller establishes identity stability, normalization,
 * snapshot completeness, repeatability, and write-free scope boundaries.
 */
export function compareLoopQueryDistinctKeyWork(input: LoopQueryDistinctKeyWorkInput): {
  readonly validatorVersion: typeof LOOP_QUERY_DISTINCT_KEY_WORK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryDistinctKeyWorkDiagnostic[];
} {
  if (!isPlainObject(input)) throw new Error('invalid loop query distinct key work input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_QUERY_DISTINCT_KEY_WORK_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const matched = [...after.entries()]
    .filter(([key]) => before.has(key))
    .map(([key, current]) => ({ previous: before.get(key)!, current }))
    .sort((left, right) => compareWorkloads(left.current, right.current));

  const diagnostics: LoopQueryDistinctKeyWorkDiagnostic[] = [];
  for (const { previous, current } of matched) {
    if (
      previous.repeatable === 'not-repeatable' ||
      current.repeatable === 'not-repeatable' ||
      previous.interveningWrite === 'present' ||
      current.interveningWrite === 'present'
    )
      continue;

    if (
      previous.repeatable === 'unknown' ||
      current.repeatable === 'unknown' ||
      previous.interveningWrite === 'unknown' ||
      current.interveningWrite === 'unknown' ||
      !previous.completeKeys ||
      !current.completeKeys
    ) {
      return {
        validatorVersion: LOOP_QUERY_DISTINCT_KEY_WORK_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      };
    }

    if (current.redundantKeyWork <= previous.redundantKeyWork) continue;
    if (diagnostics.length >= DIAGNOSTIC_LIMIT) break;

    diagnostics.push({
      code: 'redundant-key-work-increased',
      scopeIdentity: current.scopeIdentity,
      siteIdentity: current.siteIdentity,
      readIdentity: current.readIdentity,
      tenantIdentity: current.tenantIdentity,
      predicateIdentity: current.predicateIdentity,
      before: {
        file: previous.file,
        line: previous.line,
        batchCount: previous.batchCount,
        distinctPerBatchWork: previous.distinctPerBatchWork,
        distinctUnionWork: previous.distinctUnionWork,
        redundantKeyWork: previous.redundantKeyWork,
      },
      after: {
        file: current.file,
        line: current.line,
        batchCount: current.batchCount,
        distinctPerBatchWork: current.distinctPerBatchWork,
        distinctUnionWork: current.distinctUnionWork,
        redundantKeyWork: current.redundantKeyWork,
      },
      redundantKeyWorkDelta: current.redundantKeyWork - previous.redundantKeyWork,
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_DISTINCT_KEY_WORK_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
