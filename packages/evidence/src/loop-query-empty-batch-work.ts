/** Compares caller-normalized work on proven empty batches; it does not inspect or execute code. */
export const LOOP_QUERY_EMPTY_BATCH_WORK_VERSION = '1.0.0';

export type EmptyBatchQueryMultiplicity = 'unknown' | 'single' | 'repeated';
export type EmptyInputBehavior = 'no-work' | 'work-required' | 'unknown';

export interface LoopQueryEmptyBatchSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: EmptyBatchQueryMultiplicity;
  /** Number of caller-proven empty batches in this comparable workload. */
  readonly emptyBatchCount: number;
  /** Total invocations made for those empty batches, including fanout when supplied. */
  readonly emptyBatchCalls: number;
  /** Caller-established contract for invoking this query with an empty batch. */
  readonly emptyInputBehavior: EmptyInputBehavior;
}

export interface LoopQueryEmptyBatchSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryEmptyBatchSite[];
}

export interface LoopQueryEmptyBatchWorkInput {
  readonly before: LoopQueryEmptyBatchSnapshot;
  readonly after: LoopQueryEmptyBatchSnapshot;
}

interface EmptyBatchLocation {
  readonly file: string;
  readonly line: number;
  readonly emptyBatchCount: number;
  readonly calls: number;
}

export type LoopQueryEmptyBatchWorkDiagnostic =
  | {
      readonly code: 'empty-batch-calls-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: EmptyBatchLocation;
      readonly after: EmptyBatchLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

const SITE_LIMIT = 10_000;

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
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function normalizeSnapshot(
  value: LoopQueryEmptyBatchSnapshot,
): Map<string, LoopQueryEmptyBatchSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query empty-batch inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query empty-batch inventory');

  const sites = new Map<string, LoopQueryEmptyBatchSite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      !Number.isSafeInteger(site.emptyBatchCount) ||
      site.emptyBatchCount < 0 ||
      !Number.isSafeInteger(site.emptyBatchCalls) ||
      site.emptyBatchCalls < 0 ||
      !['no-work', 'work-required', 'unknown'].includes(site.emptyInputBehavior)
    )
      throw new Error('invalid loop query empty-batch site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query empty-batch site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query empty-batch function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site });
  }
  return sites;
}

/** Caller establishes stable identities, complete inventories, comparable inputs and the no-work contract. */
export function compareLoopQueryEmptyBatchWork(input: LoopQueryEmptyBatchWorkInput): {
  readonly validatorVersion: typeof LOOP_QUERY_EMPTY_BATCH_WORK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryEmptyBatchWorkDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query empty-batch input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion:
      LOOP_QUERY_EMPTY_BATCH_WORK_VERSION as typeof LOOP_QUERY_EMPTY_BATCH_WORK_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const, evidenceLevel: 'model_inferred' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryEmptyBatchWorkDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated'
    )
      continue;
    if (
      previous.emptyInputBehavior === 'unknown' ||
      current.emptyInputBehavior === 'unknown' ||
      previous.emptyBatchCount !== current.emptyBatchCount
    )
      return inconclusive();
    if (
      previous.emptyInputBehavior !== 'no-work' ||
      current.emptyInputBehavior !== 'no-work' ||
      current.emptyBatchCalls <= previous.emptyBatchCalls ||
      current.emptyBatchCount === 0
    )
      continue;
    diagnostics.push({
      code: 'empty-batch-calls-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        emptyBatchCount: previous.emptyBatchCount,
        calls: previous.emptyBatchCalls,
      },
      after: {
        file: current.file,
        line: current.line,
        emptyBatchCount: current.emptyBatchCount,
        calls: current.emptyBatchCalls,
      },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_EMPTY_BATCH_WORK_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
