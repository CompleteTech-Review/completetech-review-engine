/** Compares caller-normalized row budgets; it does not inspect or execute queries. */
export const LOOP_QUERY_RESULT_GROWTH_VERSION = '1.0.0';

export type LoopQueryResultGrowthMultiplicity = 'unknown' | 'single' | 'repeated';

export type NormalizedRowLimit =
  | { readonly kind: 'finite'; readonly maxRows: number }
  | { readonly kind: 'unbounded' }
  | { readonly kind: 'unknown' };

export interface LoopQueryResultGrowthSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this read site within its function, including nesting context as needed. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQueryResultGrowthMultiplicity;
  /** Product of enclosing loop iteration bounds, or null when unavailable. Zero is valid. */
  readonly iterations: number | null;
  /** Caller-normalized effective per-read limit. */
  readonly effectiveLimit: NormalizedRowLimit;
}

export interface LoopQueryResultGrowthSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryResultGrowthSite[];
}

export interface LoopQueryResultGrowthInput {
  readonly before: LoopQueryResultGrowthSnapshot;
  readonly after: LoopQueryResultGrowthSnapshot;
}

interface RowBudgetLocation {
  readonly file: string;
  readonly line: number;
  readonly iterations: number;
  readonly maxRows: number;
  readonly upperBound: number;
}

type InconclusiveReason =
  | 'incomplete-input'
  | 'unknown-multiplicity'
  | 'missing-iteration-bound'
  | 'missing-row-limit'
  | 'overflow';

export type LoopQueryResultGrowthDiagnostic =
  | {
      readonly code: 'row-budget-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: RowBudgetLocation;
      readonly after: RowBudgetLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: InconclusiveReason;
      readonly functionIdentity?: string;
      readonly siteIdentity?: string;
      readonly functionName?: string;
      readonly before?: { readonly file: string; readonly line: number };
      readonly after?: { readonly file: string; readonly line: number };
    };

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

function normalizeLimit(value: unknown): NormalizedRowLimit {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid loop query result growth limit');
  const candidate = value as { readonly kind?: unknown; readonly maxRows?: unknown };
  if (candidate.kind === 'finite') {
    if (
      typeof candidate.maxRows !== 'number' ||
      !Number.isSafeInteger(candidate.maxRows) ||
      candidate.maxRows < 1
    )
      throw new Error('invalid finite loop query result growth limit');
    return { kind: 'finite', maxRows: candidate.maxRows };
  }
  if (candidate.kind === 'unknown' || candidate.kind === 'unbounded') {
    if (candidate.maxRows !== undefined)
      throw new Error('unexpected maxRows for non-finite loop query result growth limit');
    return { kind: candidate.kind };
  }
  throw new Error('invalid loop query result growth limit');
}

function normalizeSnapshot(
  value: LoopQueryResultGrowthSnapshot,
): Map<string, LoopQueryResultGrowthSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query result growth inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query result growth inventory');

  const sites = new Map<string, LoopQueryResultGrowthSite>();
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
      (site.iterations !== null && (!Number.isSafeInteger(site.iterations) || site.iterations < 0))
    )
      throw new Error('invalid loop query result growth site');

    const effectiveLimit = normalizeLimit(site.effectiveLimit);
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query result growth site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query result growth function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site, effectiveLimit });
  }
  return sites;
}

function upperBound(site: LoopQueryResultGrowthSite): number | null {
  if (site.iterations === null || site.effectiveLimit.kind !== 'finite') return null;
  if (
    site.iterations !== 0 &&
    site.effectiveLimit.maxRows > Number.MAX_SAFE_INTEGER / site.iterations
  )
    return null;
  return site.iterations * site.effectiveLimit.maxRows;
}

function location(site: LoopQueryResultGrowthSite, upper: number): RowBudgetLocation {
  if (site.effectiveLimit.kind !== 'finite' || site.iterations === null)
    throw new Error('cannot create a finite row budget location');
  return {
    file: site.file,
    line: site.line,
    iterations: site.iterations,
    maxRows: site.effectiveLimit.maxRows,
    upperBound: upper,
  };
}

/** Caller establishes stable identities, complete inventories, loop bounds, and normalized limits. */
export function compareLoopQueryResultGrowth(input: LoopQueryResultGrowthInput): {
  readonly validatorVersion: typeof LOOP_QUERY_RESULT_GROWTH_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryResultGrowthDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query result growth input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const diagnostics: LoopQueryResultGrowthDiagnostic[] = [];
  if (!input.before.complete || !input.after.complete) {
    diagnostics.push({ code: 'inconclusive', reason: 'incomplete-input' });
  } else {
    const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
    for (const key of keys) {
      const previous = before.get(key);
      const current = after.get(key);
      if (!previous || !current) continue;
      if (previous.multiplicity === 'unknown' || current.multiplicity === 'unknown') {
        diagnostics.push({
          code: 'inconclusive',
          reason: 'unknown-multiplicity',
          functionIdentity: current.functionIdentity,
          siteIdentity: current.siteIdentity,
          functionName: current.functionName,
          before: { file: previous.file, line: previous.line },
          after: { file: current.file, line: current.line },
        });
        continue;
      }
      if (previous.multiplicity !== 'repeated' || current.multiplicity !== 'repeated') continue;
      const identity = {
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        before: { file: previous.file, line: previous.line },
        after: { file: current.file, line: current.line },
      };
      if (previous.iterations === null || current.iterations === null) {
        diagnostics.push({ code: 'inconclusive', reason: 'missing-iteration-bound', ...identity });
        continue;
      }
      if (previous.effectiveLimit.kind !== 'finite' || current.effectiveLimit.kind !== 'finite') {
        diagnostics.push({ code: 'inconclusive', reason: 'missing-row-limit', ...identity });
        continue;
      }
      const beforeBound = upperBound(previous);
      const afterBound = upperBound(current);
      if (beforeBound === null || afterBound === null) {
        diagnostics.push({ code: 'inconclusive', reason: 'overflow', ...identity });
        continue;
      }
      if (afterBound > beforeBound) {
        diagnostics.push({
          code: 'row-budget-increased',
          functionIdentity: current.functionIdentity,
          siteIdentity: current.siteIdentity,
          functionName: current.functionName,
          before: location(previous, beforeBound),
          after: location(current, afterBound),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return {
    validatorVersion: LOOP_QUERY_RESULT_GROWTH_VERSION,
    status: diagnostics.some((diagnostic) => diagnostic.code === 'inconclusive')
      ? 'inconclusive'
      : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
