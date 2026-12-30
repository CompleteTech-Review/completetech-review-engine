/** Compares caller-normalized loop bounds; it does not inspect or execute code. */
export const LOOP_QUERY_FANOUT_VERSION = '1.0.0';

export type LoopQueryFanoutMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopQueryFanoutSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQueryFanoutMultiplicity;
  /** One explicit upper bound per enclosing loop, from outermost to innermost. */
  readonly loopBounds: readonly (number | null)[];
  /** Only exactly one call per iteration is comparable. */
  readonly callsPerIteration: 1 | 'unknown';
}

export interface LoopQueryFanoutSnapshot {
  /** False when control flow or site inventory is incomplete. */
  readonly complete: boolean;
  readonly sites: readonly LoopQueryFanoutSite[];
}

export interface LoopQueryFanoutInput {
  readonly before: LoopQueryFanoutSnapshot;
  readonly after: LoopQueryFanoutSnapshot;
}

interface FanoutLocation {
  readonly file: string;
  readonly line: number;
  readonly upperBound: number;
}

export type LoopQueryFanoutDiagnostic =
  | {
      readonly code: 'upper-bound-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: FanoutLocation;
      readonly after: FanoutLocation;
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

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function normalizeSnapshot(value: LoopQueryFanoutSnapshot): Map<string, LoopQueryFanoutSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query fanout inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query fanout inventory');

  const sites = new Map<string, LoopQueryFanoutSite>();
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
      !Array.isArray(site.loopBounds) ||
      site.loopBounds.length > LOOP_DEPTH_LIMIT ||
      site.loopBounds.some(
        (bound: unknown) =>
          bound !== null && (!Number.isSafeInteger(bound) || (bound as number) < 0),
      ) ||
      ![1, 'unknown'].includes(site.callsPerIteration)
    )
      throw new Error('invalid loop query fanout site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query fanout site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query fanout function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      loopBounds: [...site.loopBounds],
      callsPerIteration: site.callsPerIteration,
    });
  }
  return sites;
}

function upperBound(loopBounds: readonly (number | null)[]): number | null {
  if (loopBounds.some((bound) => bound === null)) return null;
  if (loopBounds.some((bound) => bound === 0)) return 0;

  let product = 1;
  for (const bound of loopBounds) {
    if (bound === null) return null;
    if (bound !== 0 && product > Number.MAX_SAFE_INTEGER / bound) return null;
    product *= bound;
  }
  return product;
}

/** Caller establishes identity stability, complete control flow and explicit loop bounds. */
export function compareLoopQueryFanout(input: LoopQueryFanoutInput): {
  readonly validatorVersion: typeof LOOP_QUERY_FANOUT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryFanoutDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query fanout input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: LOOP_QUERY_FANOUT_VERSION as typeof LOOP_QUERY_FANOUT_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryFanoutDiagnostic[] = [];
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
    if (previous.callsPerIteration !== 1 || current.callsPerIteration !== 1) return inconclusive();
    const beforeBound = upperBound(previous.loopBounds);
    const afterBound = upperBound(current.loopBounds);
    if (beforeBound === null || afterBound === null) return inconclusive();
    if (afterBound <= beforeBound) continue;
    diagnostics.push({
      code: 'upper-bound-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: { file: previous.file, line: previous.line, upperBound: beforeBound },
      after: { file: current.file, line: current.line, upperBound: afterBound },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_FANOUT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
