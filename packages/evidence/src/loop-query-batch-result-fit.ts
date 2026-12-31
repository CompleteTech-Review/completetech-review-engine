/** Compares normalized batch and result bounds; it does not inspect or execute queries. */
export const LOOP_QUERY_BATCH_RESULT_FIT_VERSION = '1.0.0';

export type BatchResultMultiplicity = 'unknown' | 'single' | 'repeated';
export type BatchResultUncertainty = 'yes' | 'no' | 'unknown';

export interface LoopQueryBatchResultFitSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: BatchResultMultiplicity;
  /** Number of requested keys; null means cardinality is unresolved. */
  readonly requestedKeyCount: number | null;
  /** Explicit maximum number of keys placed in one request. */
  readonly maxBatchSize: number | null;
  /** Known per-query result limit. */
  readonly rowLimit: number | null;
  /** Caller-established guarantee that each requested key returns exactly one row. */
  readonly oneRowPerRequestedKey: BatchResultUncertainty;
  /** Whether requested keys are deduplicated before querying. */
  readonly deduplicatesKeys: BatchResultUncertainty;
  /** Whether continuation/pagination retrieves rows beyond the per-query limit. */
  readonly continuationHandled: BatchResultUncertainty;
}

export interface LoopQueryBatchResultFitSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryBatchResultFitSite[];
}

export interface LoopQueryBatchResultFitInput {
  readonly before: LoopQueryBatchResultFitSnapshot;
  readonly after: LoopQueryBatchResultFitSnapshot;
}

interface BoundLocation {
  readonly file: string;
  readonly line: number;
  readonly batchSize: number;
  readonly rowLimit: number;
}

export type LoopQueryBatchResultFitDiagnostic =
  | {
      readonly code: 'batch-may-exceed-row-limit';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: BoundLocation;
      readonly after: BoundLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const uncertaintyValues = ['yes', 'no', 'unknown'];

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
  value: LoopQueryBatchResultFitSnapshot,
): Map<string, LoopQueryBatchResultFitSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query batch result fit inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query batch result fit inventory');

  const sites = new Map<string, LoopQueryBatchResultFitSite>();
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
      (site.requestedKeyCount !== null &&
        (!Number.isSafeInteger(site.requestedKeyCount) || site.requestedKeyCount < 0)) ||
      (site.maxBatchSize !== null &&
        (!Number.isSafeInteger(site.maxBatchSize) || site.maxBatchSize < 1)) ||
      (site.rowLimit !== null && (!Number.isSafeInteger(site.rowLimit) || site.rowLimit < 1)) ||
      !uncertaintyValues.includes(site.oneRowPerRequestedKey) ||
      !uncertaintyValues.includes(site.deduplicatesKeys) ||
      !uncertaintyValues.includes(site.continuationHandled)
    )
      throw new Error('invalid loop query batch result fit site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query batch result fit site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query batch result fit function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site });
  }
  return sites;
}

function mismatch(site: LoopQueryBatchResultFitSite): boolean | null {
  if (
    site.requestedKeyCount === null ||
    site.maxBatchSize === null ||
    site.rowLimit === null ||
    site.oneRowPerRequestedKey === 'unknown' ||
    site.deduplicatesKeys === 'unknown' ||
    site.continuationHandled === 'unknown'
  )
    return null;
  if (
    site.oneRowPerRequestedKey !== 'yes' ||
    site.deduplicatesKeys !== 'no' ||
    site.continuationHandled === 'yes'
  )
    return false;
  const feasibleBatchSize = Math.min(site.requestedKeyCount, site.maxBatchSize);
  return feasibleBatchSize > site.rowLimit;
}

/** Caller establishes stable identity, normalized counts and the one-row contract. */
export function compareLoopQueryBatchResultFit(input: LoopQueryBatchResultFitInput): {
  readonly validatorVersion: typeof LOOP_QUERY_BATCH_RESULT_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryBatchResultFitDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query batch result fit input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: LOOP_QUERY_BATCH_RESULT_FIT_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryBatchResultFitDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current || current.multiplicity !== 'repeated') continue;
    const beforeMismatch = mismatch(previous);
    const afterMismatch = mismatch(current);
    if (beforeMismatch === null || afterMismatch === null) return inconclusive();
    if (!afterMismatch || beforeMismatch) continue;
    diagnostics.push({
      code: 'batch-may-exceed-row-limit',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        batchSize: Math.min(previous.requestedKeyCount!, previous.maxBatchSize!),
        rowLimit: previous.rowLimit!,
      },
      after: {
        file: current.file,
        line: current.line,
        batchSize: Math.min(current.requestedKeyCount!, current.maxBatchSize!),
        rowLimit: current.rowLimit!,
      },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_BATCH_RESULT_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
