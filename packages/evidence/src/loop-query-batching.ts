/** Compares caller-normalized batching observations; it does not inspect or execute code. */
export const LOOP_QUERY_BATCHING_VERSION = '1.0.0';

export type QueryBatchMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopQueryBatchSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: QueryBatchMultiplicity;
  /** Explicit fixed maximum items per request, or null when unresolved. */
  readonly batchSize: number | null;
}

export interface LoopQueryBatchSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryBatchSite[];
}

export interface LoopQueryBatchingInput {
  readonly before: LoopQueryBatchSnapshot;
  readonly after: LoopQueryBatchSnapshot;
  /** Item count supplied for both revisions, or null when it is unknown. */
  readonly itemCount: number | null;
}

interface BatchLocation {
  readonly file: string;
  readonly line: number;
  readonly batchSize: number;
  readonly calls: number;
}

export type LoopQueryBatchingDiagnostic =
  | {
      readonly code: 'batch-calls-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: BatchLocation;
      readonly after: BatchLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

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

function normalizeSnapshot(value: LoopQueryBatchSnapshot): Map<string, LoopQueryBatchSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query batching inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query batching inventory');

  const sites = new Map<string, LoopQueryBatchSite>();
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
      (site.batchSize !== null && (!Number.isSafeInteger(site.batchSize) || site.batchSize < 1))
    )
      throw new Error('invalid loop query batching site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query batching site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query batching function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      batchSize: site.batchSize,
    });
  }
  return sites;
}

function callsFor(itemCount: number, batchSize: number): number {
  return Math.floor(itemCount / batchSize) + (itemCount % batchSize === 0 ? 0 : 1);
}

/** Caller establishes identity stability, inventory completeness and supplied item count. */
export function compareLoopQueryBatching(input: LoopQueryBatchingInput): {
  readonly validatorVersion: typeof LOOP_QUERY_BATCHING_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryBatchingDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query batching input');
  if (input.itemCount !== null && (!Number.isSafeInteger(input.itemCount) || input.itemCount < 0))
    throw new Error('invalid loop query batching item count');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete || input.itemCount === null) {
    return {
      validatorVersion: LOOP_QUERY_BATCHING_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryBatchingDiagnostic[] = [];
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
    if (previous.batchSize === null || current.batchSize === null) {
      return {
        validatorVersion: LOOP_QUERY_BATCHING_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      };
    }
    if (current.batchSize >= previous.batchSize) continue;
    const beforeCalls = callsFor(input.itemCount, previous.batchSize);
    const afterCalls = callsFor(input.itemCount, current.batchSize);
    if (afterCalls <= beforeCalls) continue;
    diagnostics.push({
      code: 'batch-calls-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        batchSize: previous.batchSize,
        calls: beforeCalls,
      },
      after: {
        file: current.file,
        line: current.line,
        batchSize: current.batchSize,
        calls: afterCalls,
      },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_BATCHING_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
