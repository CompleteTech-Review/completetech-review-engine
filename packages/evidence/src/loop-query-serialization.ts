/** Compares caller-normalized dispatch concurrency observations; it does not inspect or execute code. */
export const LOOP_QUERY_SERIALIZATION_VERSION = '1.0.0';

export type QueryDispatchMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopQuerySerializationSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: QueryDispatchMultiplicity;
  /**
   * Explicit maximum concurrent dispatches in flight at once, or null when unresolved.
   * Distinct from query batch size (items combined into a single request).
   */
  readonly concurrencyLimit: number | null;
}

export interface LoopQuerySerializationSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQuerySerializationSite[];
}

export interface LoopQuerySerializationInput {
  readonly before: LoopQuerySerializationSnapshot;
  readonly after: LoopQuerySerializationSnapshot;
  /** Positive work item count supplied for both revisions, or null when unknown. */
  readonly workItemCount: number | null;
}

interface DispatchLocation {
  readonly file: string;
  readonly line: number;
  readonly concurrencyLimit: number;
  readonly dispatchWaves: number;
}

export type LoopQuerySerializationDiagnostic =
  | {
      readonly code: 'dispatch-waves-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: DispatchLocation;
      readonly after: DispatchLocation;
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

function normalizeSnapshot(
  value: LoopQuerySerializationSnapshot,
): Map<string, LoopQuerySerializationSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query serialization inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query serialization inventory');

  const sites = new Map<string, LoopQuerySerializationSite>();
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
      (site.concurrencyLimit !== null &&
        (!Number.isSafeInteger(site.concurrencyLimit) || site.concurrencyLimit < 1))
    )
      throw new Error('invalid loop query serialization site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query serialization site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query serialization function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      concurrencyLimit: site.concurrencyLimit,
    });
  }
  return sites;
}

function dispatchWavesFor(workItemCount: number, concurrencyLimit: number): number {
  return (
    Math.floor(workItemCount / concurrencyLimit) + (workItemCount % concurrencyLimit === 0 ? 0 : 1)
  );
}

/**
 * Caller establishes identity stability, inventory completeness and supplied work item count.
 * Calculated wave counts do not measure elapsed time or actual runtime load.
 */
export function compareLoopQuerySerialization(input: LoopQuerySerializationInput): {
  readonly validatorVersion: typeof LOOP_QUERY_SERIALIZATION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQuerySerializationDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query serialization input');
  if (
    input.workItemCount !== null &&
    (!Number.isSafeInteger(input.workItemCount) || input.workItemCount < 1)
  )
    throw new Error('invalid loop query serialization work item count');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete || input.workItemCount === null) {
    return {
      validatorVersion: LOOP_QUERY_SERIALIZATION_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQuerySerializationDiagnostic[] = [];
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
    if (previous.concurrencyLimit === null || current.concurrencyLimit === null) {
      return {
        validatorVersion: LOOP_QUERY_SERIALIZATION_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      };
    }
    if (current.concurrencyLimit >= previous.concurrencyLimit) continue;
    const beforeWaves = dispatchWavesFor(input.workItemCount, previous.concurrencyLimit);
    const afterWaves = dispatchWavesFor(input.workItemCount, current.concurrencyLimit);
    if (afterWaves <= beforeWaves) continue;
    diagnostics.push({
      code: 'dispatch-waves-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        concurrencyLimit: previous.concurrencyLimit,
        dispatchWaves: beforeWaves,
      },
      after: {
        file: current.file,
        line: current.line,
        concurrencyLimit: current.concurrencyLimit,
        dispatchWaves: afterWaves,
      },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_SERIALIZATION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
