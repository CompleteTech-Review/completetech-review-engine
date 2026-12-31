/** Compares caller-normalized bind-shape counts for repeated batched queries; it does not inspect code or execute queries. */
export const LOOP_QUERY_BIND_SHAPE_COUNT_VERSION = '1.0.0';

export type QueryBindShapeMultiplicity = 'unknown' | 'single' | 'repeated';
export type QueryBindShapeMode = 'expanded-list' | 'fixed-array' | 'unknown';

export interface LoopQueryBindShapeCountSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  /** Explicit caller-owned query template identity (never inferred from SQL text). */
  readonly queryTemplateIdentity: string;
  readonly multiplicity: QueryBindShapeMultiplicity;
  /** Whether the variable list expands into positional binds or binds as a fixed-shape array. */
  readonly bindingMode: QueryBindShapeMode;
  /** Fixed bind parameters present on every execution, or null when unresolved. */
  readonly fixedBindCount: number | null;
  /** Number of bind parameters consumed per key in an expanded list, or null when unresolved/unused. */
  readonly perKeyBindWidth: number | null;
  /** Normalized batch sizes (key counts) supplied for this site, or null when unknown. */
  readonly batchSizes: readonly number[] | null;
}

export interface LoopQueryBindShapeCountSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryBindShapeCountSite[];
}

export interface LoopQueryBindShapeCountInput {
  readonly before: LoopQueryBindShapeCountSnapshot;
  readonly after: LoopQueryBindShapeCountSnapshot;
}

export interface BindShapeFrequency {
  readonly bindCount: number;
  readonly executions: number;
}

export interface BindShapeLocation {
  readonly file: string;
  readonly line: number;
  readonly queryTemplateIdentity: string;
  readonly bindingMode: Exclude<QueryBindShapeMode, 'unknown'>;
  readonly fixedBindCount: number;
  readonly perKeyBindWidth: number | null;
  readonly totalKeys: number;
  readonly executedCalls: number;
  readonly skippedEmptyBatches: number;
  readonly distinctShapeCount: number;
  readonly shapes: readonly BindShapeFrequency[];
}

export type LoopQueryBindShapeCountDiagnostic =
  | {
      readonly code: 'bind-shape-count-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly queryTemplateIdentity: string;
      readonly bindingMode: Exclude<QueryBindShapeMode, 'unknown'>;
      readonly before: BindShapeLocation;
      readonly after: BindShapeLocation;
      readonly additionalShapes: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface LoopQueryBindShapeCountResult {
  readonly validatorVersion: typeof LOOP_QUERY_BIND_SHAPE_COUNT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryBindShapeCountDiagnostic[];
}

interface ResolvedBindShapeSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly queryTemplateIdentity: string;
  readonly multiplicity: QueryBindShapeMultiplicity;
  readonly bindingMode: Exclude<QueryBindShapeMode, 'unknown'>;
  readonly fixedBindCount: number;
  readonly perKeyBindWidth: number | null;
  readonly batchSizes: readonly number[];
}

const SITE_LIMIT = 10_000;
const BATCH_LIMIT = 100_000;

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

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeBatchSizes(value: unknown): readonly number[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) throw new Error('invalid loop query bind shape batch sizes');
  if (value.length > BATCH_LIMIT)
    throw new Error('invalid or oversized loop query bind shape batch sizes');

  const normalized: number[] = [];
  let totalKeys = 0;
  for (const batchSize of value) {
    if (!isNonNegativeSafeInteger(batchSize))
      throw new Error('invalid loop query bind shape batch size');
    if (batchSize > Number.MAX_SAFE_INTEGER - totalKeys)
      throw new Error('unsafe loop query bind shape key total');
    totalKeys += batchSize;
    normalized.push(batchSize);
  }
  return normalized;
}

function normalizeSnapshot(
  value: LoopQueryBindShapeCountSnapshot,
): Map<string, LoopQueryBindShapeCountSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query bind shape inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query bind shape inventory');

  const sites = new Map<string, LoopQueryBindShapeCountSite>();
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
      !isPositiveSafeInteger(site.line) ||
      !validText(site.queryTemplateIdentity, 512) ||
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      !['expanded-list', 'fixed-array', 'unknown'].includes(site.bindingMode) ||
      (site.fixedBindCount !== null && !isNonNegativeSafeInteger(site.fixedBindCount)) ||
      (site.perKeyBindWidth !== null && !isNonNegativeSafeInteger(site.perKeyBindWidth)) ||
      (site.bindingMode === 'expanded-list' &&
        site.perKeyBindWidth !== null &&
        site.perKeyBindWidth < 1)
    )
      throw new Error('invalid loop query bind shape site');

    const batchSizes = normalizeBatchSizes(site.batchSizes);
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query bind shape site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query bind shape function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      queryTemplateIdentity: site.queryTemplateIdentity,
      multiplicity: site.multiplicity,
      bindingMode: site.bindingMode,
      fixedBindCount: site.fixedBindCount,
      perKeyBindWidth: site.perKeyBindWidth,
      batchSizes,
    });
  }
  return sites;
}

function isResolvedSite(site: LoopQueryBindShapeCountSite): site is ResolvedBindShapeSite {
  if (site.bindingMode === 'unknown' || site.fixedBindCount === null || site.batchSizes === null)
    return false;
  if (site.bindingMode === 'expanded-list' && site.perKeyBindWidth === null) return false;
  return true;
}

function computeBindShapeLocation(site: ResolvedBindShapeSite): BindShapeLocation {
  const counts = new Map<number, number>();
  let totalKeys = 0;
  let executedCalls = 0;
  let skippedEmptyBatches = 0;

  for (const batchSize of site.batchSizes) {
    if (batchSize === 0) {
      skippedEmptyBatches += 1;
      continue;
    }

    totalKeys += batchSize;
    executedCalls += 1;

    let bindCount = site.fixedBindCount;
    if (site.bindingMode === 'expanded-list') {
      const width = site.perKeyBindWidth!;
      if (batchSize > Math.floor(Number.MAX_SAFE_INTEGER / width))
        throw new Error('unsafe loop query bind shape parameter count');
      const expandedBinds = batchSize * width;
      if (expandedBinds > Number.MAX_SAFE_INTEGER - site.fixedBindCount)
        throw new Error('unsafe loop query bind shape parameter count');
      bindCount = site.fixedBindCount + expandedBinds;
    }

    counts.set(bindCount, (counts.get(bindCount) ?? 0) + 1);
  }

  const shapes: BindShapeFrequency[] = [...counts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([bindCount, executions]) => ({ bindCount, executions }));

  return {
    file: site.file,
    line: site.line,
    queryTemplateIdentity: site.queryTemplateIdentity,
    bindingMode: site.bindingMode,
    fixedBindCount: site.fixedBindCount,
    perKeyBindWidth: site.perKeyBindWidth,
    totalKeys,
    executedCalls,
    skippedEmptyBatches,
    distinctShapeCount: shapes.length,
    shapes,
  };
}

function inconclusiveResult(): LoopQueryBindShapeCountResult {
  return {
    validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Caller establishes identity stability, template identity, binding mode, inventory completeness, and normalized batch sizes. */
export function compareLoopQueryBindShapeCounts(
  input: LoopQueryBindShapeCountInput,
): LoopQueryBindShapeCountResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query bind shape count input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) return inconclusiveResult();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryBindShapeCountDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated' ||
      previous.queryTemplateIdentity !== current.queryTemplateIdentity
    )
      continue;

    if (!isResolvedSite(previous) || !isResolvedSite(current)) return inconclusiveResult();
    if (previous.bindingMode !== current.bindingMode) return inconclusiveResult();

    const beforeLocation = computeBindShapeLocation(previous);
    const afterLocation = computeBindShapeLocation(current);
    if (beforeLocation.totalKeys !== afterLocation.totalKeys) return inconclusiveResult();
    if (afterLocation.distinctShapeCount <= beforeLocation.distinctShapeCount) continue;

    diagnostics.push({
      code: 'bind-shape-count-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      queryTemplateIdentity: current.queryTemplateIdentity,
      bindingMode: current.bindingMode,
      before: beforeLocation,
      after: afterLocation,
      additionalShapes: afterLocation.distinctShapeCount - beforeLocation.distinctShapeCount,
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_BIND_SHAPE_COUNT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
