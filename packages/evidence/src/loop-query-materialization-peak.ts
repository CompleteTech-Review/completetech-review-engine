/** Compares caller-normalized retained query batch payload bounds; it does not inspect or execute code. */
export const LOOP_QUERY_MATERIALIZATION_PEAK_VERSION = '1.0.0';

export interface LoopQueryMaterializationSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: 'unknown' | 'single' | 'repeated';
  /** Ordered rows returned by each fetch; null means the batch plan is unknown. */
  readonly batchRowCounts: readonly number[] | null;
  /** Caller-projected fixed payload bytes per row; null means unknown. */
  readonly projectedBytesPerRow: number | null;
}

export interface LoopQueryMaterializationSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryMaterializationSite[];
}

export interface LoopQueryMaterializationPeakInput {
  readonly before: LoopQueryMaterializationSnapshot;
  readonly after: LoopQueryMaterializationSnapshot;
}

export interface LoopQueryMaterializationPeakLocation {
  readonly file: string;
  readonly line: number;
  readonly totalRows: number;
  readonly batchCount: number;
  readonly maxBatchRows: number;
  readonly consumingPeakBytes: number;
  readonly retainingPeakBytes: number;
}

export type LoopQueryMaterializationPeakDiagnostic =
  | {
      readonly code: 'retained-payload-peak-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: LoopQueryMaterializationPeakLocation;
      readonly after: LoopQueryMaterializationPeakLocation;
      readonly retainedPeakIncreaseBytes: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

interface ResolvedPlan {
  readonly site: LoopQueryMaterializationSite;
  readonly totalRows: number;
  readonly maxBatchRows: number;
  readonly consumingPeakBytes: number;
  readonly retainingPeakBytes: number;
}

const SITE_LIMIT = 10_000;
const BATCH_LIMIT = 100_000;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function inconclusive(): LoopQueryMaterializationPeakDiagnostic[] {
  return [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }];
}

function normalizeSnapshot(
  value: LoopQueryMaterializationSnapshot,
): Map<string, LoopQueryMaterializationSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query materialization inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query materialization inventory');
  const sites = new Map<string, LoopQueryMaterializationSite>();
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
      (site.projectedBytesPerRow !== null &&
        !isNonNegativeSafeInteger(site.projectedBytesPerRow)) ||
      (site.batchRowCounts !== null && !Array.isArray(site.batchRowCounts))
    )
      throw new Error('invalid loop query materialization site');
    if (site.batchRowCounts !== null && site.batchRowCounts.length > BATCH_LIMIT)
      throw new Error('invalid or oversized loop query materialization batches');
    if (
      site.batchRowCounts !== null &&
      site.batchRowCounts.some((count: unknown) => !isNonNegativeSafeInteger(count))
    )
      throw new Error('invalid loop query materialization batch row count');
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query materialization site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query materialization function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, site);
  }
  return sites;
}

function resolve(site: LoopQueryMaterializationSite): ResolvedPlan | null {
  if (
    site.multiplicity !== 'repeated' ||
    site.batchRowCounts === null ||
    site.projectedBytesPerRow === null
  )
    return null;
  let totalRows = 0;
  let maxBatchRows = 0;
  for (const rows of site.batchRowCounts) {
    if (rows > Number.MAX_SAFE_INTEGER - totalRows) return null;
    totalRows += rows;
    maxBatchRows = Math.max(maxBatchRows, rows);
  }
  if (
    totalRows !== 0 &&
    site.projectedBytesPerRow > Math.floor(Number.MAX_SAFE_INTEGER / totalRows)
  )
    return null;
  if (
    maxBatchRows !== 0 &&
    site.projectedBytesPerRow > Math.floor(Number.MAX_SAFE_INTEGER / maxBatchRows)
  )
    return null;
  return {
    site,
    totalRows,
    maxBatchRows,
    consumingPeakBytes: maxBatchRows * site.projectedBytesPerRow,
    retainingPeakBytes: totalRows * site.projectedBytesPerRow,
  };
}

function location(plan: ResolvedPlan): LoopQueryMaterializationPeakLocation {
  return {
    file: plan.site.file,
    line: plan.site.line,
    totalRows: plan.totalRows,
    batchCount: plan.site.batchRowCounts!.length,
    maxBatchRows: plan.maxBatchRows,
    consumingPeakBytes: plan.consumingPeakBytes,
    retainingPeakBytes: plan.retainingPeakBytes,
  };
}

/** Caller establishes stable identities, complete inventories, and projected fixed row sizes. */
export function compareLoopQueryMaterializationPeak(input: LoopQueryMaterializationPeakInput): {
  readonly validatorVersion: typeof LOOP_QUERY_MATERIALIZATION_PEAK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryMaterializationPeakDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query materialization peak input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const base = {
    validatorVersion:
      LOOP_QUERY_MATERIALIZATION_PEAK_VERSION as typeof LOOP_QUERY_MATERIALIZATION_PEAK_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!input.before.complete || !input.after.complete)
    return { ...base, status: 'inconclusive', diagnostics: inconclusive() };
  const diagnostics: LoopQueryMaterializationPeakDiagnostic[] = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated'
    )
      continue;
    const oldPlan = resolve(previous);
    const newPlan = resolve(current);
    if (!oldPlan || !newPlan)
      return { ...base, status: 'inconclusive', diagnostics: inconclusive() };
    if (newPlan.retainingPeakBytes <= oldPlan.retainingPeakBytes) continue;
    diagnostics.push({
      code: 'retained-payload-peak-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: location(oldPlan),
      after: location(newPlan),
      retainedPeakIncreaseBytes: newPlan.retainingPeakBytes - oldPlan.retainingPeakBytes,
      evidenceLevel: 'model_inferred',
    });
  }
  return { ...base, status: 'complete', diagnostics };
}
