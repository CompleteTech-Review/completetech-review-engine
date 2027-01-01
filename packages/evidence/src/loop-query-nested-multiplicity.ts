/** Compares caller-normalized loop query estimates; it does not inspect or execute code. */
export const LOOP_QUERY_NESTED_MULTIPLICITY_VERSION = '1.0.0';

export interface LoopQueryAncestor {
  /** Stable identity for this loop within its function. */
  readonly loopIdentity: string;
  /** Explicit upper bound on trips, or null when the fact is unavailable. */
  readonly iterationCount: number | null;
}

export interface LoopQueryNestedMultiplicitySite {
  readonly functionIdentity: string;
  readonly queryIdentity: string;
  readonly dataSourceIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  /** One entry per enclosing loop, ordered outermost to innermost. */
  readonly loopAncestry: readonly LoopQueryAncestor[];
  /** Bounded calls at this query site per innermost iteration, or null if unknown. */
  readonly callsPerIteration: number | null;
}

export interface LoopQueryNestedMultiplicitySnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryNestedMultiplicitySite[];
}

export interface LoopQueryNestedMultiplicityInput {
  readonly before: LoopQueryNestedMultiplicitySnapshot;
  readonly after: LoopQueryNestedMultiplicitySnapshot;
}

export interface LoopQueryNestedMultiplicityLocation {
  readonly file: string;
  readonly line: number;
  readonly totalCalls: number;
  readonly loopAncestry: readonly LoopQueryAncestor[];
}

export type LoopQueryNestedMultiplicityDiagnostic =
  | {
      readonly code: 'estimated-query-calls-increased';
      readonly functionIdentity: string;
      readonly queryIdentity: string;
      readonly dataSourceIdentity: string;
      readonly functionName: string;
      readonly before: LoopQueryNestedMultiplicityLocation;
      readonly after: LoopQueryNestedMultiplicityLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const LOOP_DEPTH_LIMIT = 256;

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

function siteKey(site: LoopQueryNestedMultiplicitySite): string {
  return [site.functionIdentity, site.queryIdentity, site.dataSourceIdentity]
    .map((part) => `${part.length}:${part}`)
    .join('');
}

function normalizeSnapshot(
  value: LoopQueryNestedMultiplicitySnapshot,
): Map<string, LoopQueryNestedMultiplicitySite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query nested multiplicity inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query nested multiplicity inventory');

  const sites = new Map<string, LoopQueryNestedMultiplicitySite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.queryIdentity, 512) ||
      !validText(site.dataSourceIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !Array.isArray(site.loopAncestry) ||
      site.loopAncestry.length > LOOP_DEPTH_LIMIT ||
      (site.callsPerIteration !== null &&
        (!Number.isSafeInteger(site.callsPerIteration) || site.callsPerIteration < 0))
    )
      throw new Error('invalid loop query nested multiplicity site');

    const loopIds = new Set<string>();
    for (const ancestor of site.loopAncestry) {
      if (
        !ancestor ||
        typeof ancestor !== 'object' ||
        Array.isArray(ancestor) ||
        !validText(ancestor.loopIdentity, 512) ||
        loopIds.has(ancestor.loopIdentity) ||
        (ancestor.iterationCount !== null &&
          (!Number.isSafeInteger(ancestor.iterationCount) || ancestor.iterationCount < 0))
      )
        throw new Error('invalid loop query nested multiplicity ancestry');
      loopIds.add(ancestor.loopIdentity);
    }

    const key = siteKey(site);
    if (sites.has(key)) throw new Error('duplicate loop query nested multiplicity site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query nested multiplicity function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      queryIdentity: site.queryIdentity,
      dataSourceIdentity: site.dataSourceIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      loopAncestry: site.loopAncestry.map((ancestor: LoopQueryAncestor) => ({
        loopIdentity: ancestor.loopIdentity,
        iterationCount: ancestor.iterationCount,
      })),
      callsPerIteration: site.callsPerIteration,
    });
  }
  return sites;
}

function estimate(site: LoopQueryNestedMultiplicitySite): number | null {
  if (site.callsPerIteration === null) return null;
  let total = site.callsPerIteration;
  for (const { iterationCount } of site.loopAncestry) {
    if (iterationCount === null) return null;
    if (iterationCount === 0) return 0;
    if (total !== 0 && total > Number.MAX_SAFE_INTEGER / iterationCount) return null;
    total *= iterationCount;
  }
  return total;
}

/** Caller establishes identity stability and supplies complete bounded loop evidence. */
export function compareLoopQueryNestedMultiplicity(input: LoopQueryNestedMultiplicityInput): {
  readonly validatorVersion: typeof LOOP_QUERY_NESTED_MULTIPLICITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryNestedMultiplicityDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query nested multiplicity input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion:
      LOOP_QUERY_NESTED_MULTIPLICITY_VERSION as typeof LOOP_QUERY_NESTED_MULTIPLICITY_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();

  const diagnostics: LoopQueryNestedMultiplicityDiagnostic[] = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    const beforeTotal = estimate(previous);
    const afterTotal = estimate(current);
    if (beforeTotal === null || afterTotal === null) return inconclusive();
    if (afterTotal <= beforeTotal) continue;
    diagnostics.push({
      code: 'estimated-query-calls-increased',
      functionIdentity: current.functionIdentity,
      queryIdentity: current.queryIdentity,
      dataSourceIdentity: current.dataSourceIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        totalCalls: beforeTotal,
        loopAncestry: previous.loopAncestry,
      },
      after: {
        file: current.file,
        line: current.line,
        totalCalls: afterTotal,
        loopAncestry: current.loopAncestry,
      },
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: LOOP_QUERY_NESTED_MULTIPLICITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
