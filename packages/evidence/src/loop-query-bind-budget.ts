/** Compares caller-normalized bind-budget observations; it does not inspect or execute code. */
export const LOOP_QUERY_BIND_BUDGET_VERSION = '1.0.0';

export type QueryBindStrategy = 'expanded' | 'array' | 'unknown';

export interface LoopQueryBindBudgetSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: 'unknown' | 'single' | 'repeated';
  readonly bindStrategy: QueryBindStrategy;
  /** Explicit maximum number of items in one query batch. */
  readonly batchSize: number | null;
  /** Parameters independent of the number of items in a batch. */
  readonly fixedParameters: number | null;
  /** Parameters used for each item when expanded; zero for an array parameter. */
  readonly parametersPerItem: number | null;
  /** Explicit statement parameter ceiling supplied by the caller. */
  readonly parameterLimit: number | null;
}

export interface LoopQueryBindBudgetSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryBindBudgetSite[];
}

export interface LoopQueryBindBudgetInput {
  readonly before: LoopQueryBindBudgetSnapshot;
  readonly after: LoopQueryBindBudgetSnapshot;
  /** Actual item count supplied for both revisions, or null when unknown. */
  readonly itemCount: number | null;
}

interface BudgetLocation {
  readonly file: string;
  readonly line: number;
  readonly capacity: number;
  readonly peakBoundParameters: number;
  readonly excess: number;
}

export type LoopQueryBindBudgetDiagnostic =
  | {
      readonly code: 'bind-budget-exceeded';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: BudgetLocation;
      readonly after: BudgetLocation;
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

function validOptionalCount(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 0);
}

function normalizeSnapshot(
  value: LoopQueryBindBudgetSnapshot,
): Map<string, LoopQueryBindBudgetSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query bind budget inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query bind budget inventory');

  const sites = new Map<string, LoopQueryBindBudgetSite>();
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
      !['expanded', 'array', 'unknown'].includes(site.bindStrategy) ||
      !validOptionalCount(site.batchSize) ||
      (site.batchSize !== null && site.batchSize < 1) ||
      !validOptionalCount(site.fixedParameters) ||
      !validOptionalCount(site.parametersPerItem) ||
      !validOptionalCount(site.parameterLimit) ||
      (site.bindStrategy === 'expanded' && site.parametersPerItem === 0) ||
      (site.bindStrategy === 'array' && site.parametersPerItem !== 0)
    )
      throw new Error('invalid loop query bind budget site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query bind budget site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query bind budget function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site });
  }
  return sites;
}

function peakBoundParameters(site: LoopQueryBindBudgetSite, itemCount: number): number | null {
  if (
    site.bindStrategy === 'unknown' ||
    site.batchSize === null ||
    site.fixedParameters === null ||
    site.parametersPerItem === null
  )
    return null;
  if (itemCount === 0) return 0;
  const itemsInLargestBatch = Math.min(site.batchSize, itemCount);
  const perItem = site.parametersPerItem;
  if (perItem !== 0 && itemsInLargestBatch > Math.floor(Number.MAX_SAFE_INTEGER / perItem))
    return null;
  const itemParameters = perItem * itemsInLargestBatch;
  if (site.fixedParameters > Number.MAX_SAFE_INTEGER - itemParameters) return null;
  return site.fixedParameters + itemParameters;
}

/** Caller establishes identity stability, inventory completeness and supplied workload relevance. */
export function compareLoopQueryBindBudget(input: LoopQueryBindBudgetInput): {
  readonly validatorVersion: typeof LOOP_QUERY_BIND_BUDGET_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryBindBudgetDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query bind budget input');
  if (input.itemCount !== null && (!Number.isSafeInteger(input.itemCount) || input.itemCount < 0))
    throw new Error('invalid loop query bind budget item count');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: LOOP_QUERY_BIND_BUDGET_VERSION as typeof LOOP_QUERY_BIND_BUDGET_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete || input.itemCount === null)
    return inconclusive();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryBindBudgetDiagnostic[] = [];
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
    if (previous.parameterLimit === null || current.parameterLimit === null) return inconclusive();
    const previousPeak = peakBoundParameters(previous, input.itemCount);
    const currentPeak = peakBoundParameters(current, input.itemCount);
    if (previousPeak === null || currentPeak === null) return inconclusive();
    const previousOver = previousPeak > previous.parameterLimit;
    const currentOver = currentPeak > current.parameterLimit;
    if (!currentOver || previousOver) continue;
    diagnostics.push({
      code: 'bind-budget-exceeded',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        capacity: previous.parameterLimit,
        peakBoundParameters: previousPeak,
        excess: Math.max(0, previousPeak - previous.parameterLimit),
      },
      after: {
        file: current.file,
        line: current.line,
        capacity: current.parameterLimit,
        peakBoundParameters: currentPeak,
        excess: currentPeak - current.parameterLimit,
      },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_BIND_BUDGET_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
