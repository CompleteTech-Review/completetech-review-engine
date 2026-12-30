/** Compares caller-resolved equality predicates with declared index prefixes; it never plans queries. */
export const LOOP_QUERY_INDEX_COVERAGE_VERSION = '1.0.0';

export type LoopQueryIndexMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopQueryIndexSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this read site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQueryIndexMultiplicity;
  readonly schema: string;
  readonly relation: string;
  /** Caller-resolved columns constrained by equality predicates. */
  readonly equalityColumns: readonly string[];
}

export type DeclaredLoopQueryIndex =
  | {
      readonly schema: string;
      readonly relation: string;
      readonly name: string;
      readonly kind: 'ordinary';
      /** Ordered index key columns; INCLUDE columns must not be supplied here. */
      readonly columns: readonly string[];
    }
  | {
      readonly schema: string;
      readonly relation: string;
      readonly name: string;
      readonly kind: 'partial' | 'expression' | 'unknown';
    };

export interface LoopQueryIndexCoverageSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryIndexSite[];
  readonly indexes: readonly DeclaredLoopQueryIndex[];
}

export interface LoopQueryIndexCoverageInput {
  readonly before: LoopQueryIndexCoverageSnapshot;
  readonly after: LoopQueryIndexCoverageSnapshot;
}

interface IndexCoverageLocation {
  readonly file: string;
  readonly line: number;
  readonly coveredPrefixLength: number;
}

export type LoopQueryIndexCoverageDiagnostic =
  | {
      readonly code: 'index-prefix-coverage-lost';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: IndexCoverageLocation;
      readonly after: IndexCoverageLocation;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const INDEX_LIMIT = 20_000;
const COLUMN_LIMIT = 512;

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

function pairKey(first: string, second: string): string {
  return `${first.length}:${first}${second}`;
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return pairKey(functionIdentity, siteIdentity);
}

function normalizeColumns(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > COLUMN_LIMIT)
    throw new Error(`invalid ${label} columns`);
  const seen = new Set<string>();
  for (const column of value) {
    if (!validText(column, 512) || seen.has(column)) throw new Error(`invalid ${label} column`);
    seen.add(column);
  }
  return [...value];
}

function normalizeSnapshot(value: LoopQueryIndexCoverageSnapshot): {
  readonly sites: Map<string, LoopQueryIndexSite>;
  readonly indexes: readonly DeclaredLoopQueryIndex[];
} {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites) ||
    !Array.isArray(value.indexes)
  )
    throw new Error('invalid loop query index coverage inventory');
  if (value.sites.length > SITE_LIMIT || value.indexes.length > INDEX_LIMIT)
    throw new Error('invalid or oversized loop query index coverage inventory');

  const sites = new Map<string, LoopQueryIndexSite>();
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
      !validText(site.schema, 512) ||
      !validText(site.relation, 512)
    )
      throw new Error('invalid loop query index coverage site');
    const equalityColumns = normalizeColumns(site.equalityColumns, 'equality');
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query index coverage site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query index coverage function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site, equalityColumns });
  }

  const indexes: DeclaredLoopQueryIndex[] = [];
  const indexKeys = new Set<string>();
  for (const index of value.indexes) {
    if (
      !index ||
      typeof index !== 'object' ||
      Array.isArray(index) ||
      !validText(index.schema, 512) ||
      !validText(index.relation, 512) ||
      !validText(index.name, 512) ||
      !['ordinary', 'partial', 'expression', 'unknown'].includes(index.kind)
    )
      throw new Error('invalid loop query index');
    const key = `${pairKey(index.schema, index.relation)}${index.name.length}:${index.name}`;
    if (indexKeys.has(key)) throw new Error('duplicate loop query index');
    indexKeys.add(key);
    if (index.kind === 'ordinary') {
      indexes.push({ ...index, columns: normalizeColumns(index.columns, 'index') });
    } else {
      if ('columns' in index)
        throw new Error('unexpected columns for unsupported loop query index');
      indexes.push(index);
    }
  }
  return { sites, indexes };
}

function relationKey(site: Pick<LoopQueryIndexSite, 'schema' | 'relation'>): string {
  return pairKey(site.schema, site.relation);
}

function coveredPrefix(
  site: LoopQueryIndexSite,
  indexes: readonly DeclaredLoopQueryIndex[],
): number {
  const equality = new Set(site.equalityColumns);
  let best = 0;
  for (const index of indexes) {
    if (index.kind !== 'ordinary' || relationKey(index) !== relationKey(site)) continue;
    let prefix = 0;
    for (const column of index.columns) {
      if (!equality.has(column)) break;
      prefix += 1;
    }
    best = Math.max(best, prefix);
  }
  return best;
}

function hasUnsupportedIndex(
  site: LoopQueryIndexSite,
  indexes: readonly DeclaredLoopQueryIndex[],
): boolean {
  return indexes.some(
    (index) => index.kind !== 'ordinary' && relationKey(index) === relationKey(site),
  );
}

/** Caller supplies stable identities, resolved equality columns, and complete declared indexes. */
export function compareLoopQueryIndexCoverage(input: LoopQueryIndexCoverageInput): {
  readonly validatorVersion: typeof LOOP_QUERY_INDEX_COVERAGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryIndexCoverageDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query index coverage input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: LOOP_QUERY_INDEX_COVERAGE_VERSION as typeof LOOP_QUERY_INDEX_COVERAGE_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (!input.before.complete || !input.after.complete) return inconclusive();

  const keys = [...new Set([...before.sites.keys(), ...after.sites.keys()])].sort();
  const diagnostics: LoopQueryIndexCoverageDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.sites.get(key);
    const current = after.sites.get(key);
    if (!previous || !current) continue;
    if (previous.multiplicity !== 'repeated' || current.multiplicity !== 'repeated') continue;
    if (relationKey(previous) !== relationKey(current)) continue;
    const beforePrefix = coveredPrefix(previous, before.indexes);
    const afterPrefix = coveredPrefix(current, after.indexes);
    if (afterPrefix >= beforePrefix) continue;
    if (
      hasUnsupportedIndex(previous, before.indexes) ||
      hasUnsupportedIndex(current, after.indexes)
    )
      return inconclusive();
    diagnostics.push({
      code: 'index-prefix-coverage-lost',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: { file: previous.file, line: previous.line, coveredPrefixLength: beforePrefix },
      after: { file: current.file, line: current.line, coveredPrefixLength: afterPrefix },
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_INDEX_COVERAGE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
