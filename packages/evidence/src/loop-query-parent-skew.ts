/** Compares per-parent join expansion against an explicit materialization bound; it does not inspect or execute queries. */
export const LOOP_QUERY_PARENT_SKEW_VERSION = '1.0.0';

export type LoopQueryParentSkewCount = number | string;

export interface LoopQueryParentSkewJoin {
  readonly joinIdentity: string;
  readonly kind: 'left' | 'inner' | 'right' | 'full';
  readonly relationship: 'one-to-many' | 'one-to-one';
  readonly correlation: 'independent' | 'unknown';
  /** Exact child count for each parent in parentIdentities order; null marks a missing factor. */
  readonly cardinalities: readonly (LoopQueryParentSkewCount | null)[];
}

export interface LoopQueryParentSkewSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  /** Stable parent identifiers supplied by the caller; never row contents. */
  readonly parentIdentities: readonly string[];
  readonly joins: readonly LoopQueryParentSkewJoin[];
}

export interface LoopQueryParentSkewSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryParentSkewSite[];
}

export interface LoopQueryParentSkewInput {
  readonly before: LoopQueryParentSkewSnapshot;
  readonly after: LoopQueryParentSkewSnapshot;
  readonly maxRowsPerParent: LoopQueryParentSkewCount;
}

export type LoopQueryParentSkewDiagnostic =
  | {
      readonly code: 'parent-skew-exceeded';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly parentIdentity: string;
      readonly maxRowsPerParent: string;
      readonly beforeParentRows: string;
      readonly afterParentRows: string;
      readonly beforeTotalRows: string;
      readonly afterTotalRows: string;
      readonly before: { readonly file: string; readonly line: number };
      readonly after: { readonly file: string; readonly line: number };
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const JOIN_LIMIT = 100;
const PARENT_LIMIT = 100_000;
const MAX_DIGITS = 1_000;
const CANONICAL_NON_NEGATIVE_INT = /^(0|[1-9][0-9]*)$/;

interface NormalizedJoin {
  readonly joinIdentity: string;
  readonly kind: 'left' | 'inner' | 'right' | 'full';
  readonly relationship: 'one-to-many' | 'one-to-one';
  readonly correlation: 'independent' | 'unknown';
  readonly cardinalities: readonly (bigint | null)[];
}

interface NormalizedSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly parentIdentities: readonly string[];
  readonly joins: readonly NormalizedJoin[];
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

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

function parseNonNegativeBigInt(value: unknown, label: string): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`invalid ${label}`);
    }
    return BigInt(value);
  }
  if (typeof value === 'string') {
    if (
      value.length === 0 ||
      value.length > MAX_DIGITS ||
      !CANONICAL_NON_NEGATIVE_INT.test(value)
    ) {
      throw new Error(`invalid ${label}`);
    }
    return BigInt(value);
  }
  throw new Error(`invalid ${label}`);
}

function normalizeSnapshot(value: LoopQueryParentSkewSnapshot): Map<string, NormalizedSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  ) {
    throw new Error('invalid loop query parent skew inventory');
  }
  if (value.sites.length > SITE_LIMIT) {
    throw new Error('oversized loop query parent skew inventory');
  }

  const sites = new Map<string, NormalizedSite>();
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
      !Array.isArray(site.parentIdentities) ||
      site.parentIdentities.length > PARENT_LIMIT ||
      !Array.isArray(site.joins) ||
      site.joins.length < 2 ||
      site.joins.length > JOIN_LIMIT
    ) {
      throw new Error('invalid loop query parent skew site');
    }

    const parentIdSet = new Set<string>();
    const parentIdentities: string[] = [];
    for (const parentIdentity of site.parentIdentities) {
      if (!validText(parentIdentity, 512)) {
        throw new Error('invalid loop query parent identity');
      }
      if (parentIdSet.has(parentIdentity)) {
        throw new Error('duplicate loop query parent identity');
      }
      parentIdSet.add(parentIdentity);
      parentIdentities.push(parentIdentity);
    }

    const joinIds = new Set<string>();
    const joins: NormalizedJoin[] = site.joins.map((join: LoopQueryParentSkewJoin) => {
      if (
        !join ||
        typeof join !== 'object' ||
        Array.isArray(join) ||
        !validText(join.joinIdentity, 512) ||
        !['left', 'inner', 'right', 'full'].includes(join.kind) ||
        !['one-to-many', 'one-to-one'].includes(join.relationship) ||
        !['independent', 'unknown'].includes(join.correlation) ||
        !Array.isArray(join.cardinalities) ||
        join.cardinalities.length > PARENT_LIMIT
      ) {
        throw new Error('invalid loop query parent skew join');
      }
      if (joinIds.has(join.joinIdentity)) {
        throw new Error('duplicate loop query parent skew join');
      }
      joinIds.add(join.joinIdentity);

      const cardinalities: (bigint | null)[] = join.cardinalities.map(
        (count: LoopQueryParentSkewCount | null) => {
          if (count === null) return null;
          const parsed = parseNonNegativeBigInt(count, 'loop query parent skew cardinality');
          if (join.relationship === 'one-to-one' && parsed > 1n) {
            throw new Error('invalid one-to-one loop query parent skew cardinality');
          }
          return parsed;
        },
      );

      return {
        joinIdentity: join.joinIdentity,
        kind: join.kind,
        relationship: join.relationship,
        correlation: join.correlation,
        cardinalities,
      };
    });

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query parent skew site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName) {
      throw new Error('contradictory loop query parent skew function identity');
    }
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      parentIdentities,
      joins,
    });
  }
  return sites;
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((item) => setB.has(item));
}

function computePerParentRows(
  site: NormalizedSite,
): { readonly byParent: Map<string, bigint>; readonly totalRows: bigint } | null {
  const parentCount = site.parentIdentities.length;
  for (const join of site.joins) {
    if (join.kind !== 'left' || join.correlation !== 'independent') return null;
    if (join.cardinalities.length !== parentCount) return null;
    if (join.cardinalities.some((count) => count === null)) return null;
  }

  const byParent = new Map<string, bigint>();
  let totalRows = 0n;
  for (let index = 0; index < parentCount; index += 1) {
    let product = 1n;
    for (const join of site.joins) {
      const count = join.cardinalities[index]!;
      const contribution = count === 0n ? 1n : count;
      product *= contribution;
    }
    byParent.set(site.parentIdentities[index]!, product);
    totalRows += product;
  }
  return { byParent, totalRows };
}

/**
 * Exposes individual parents whose exact left-join expansion now exceeds an explicit
 * per-parent bound while aggregate joined rows remain unchanged. Caller confirms join
 * semantics, independence, stable identities and exact cardinalities.
 */
export function compareLoopQueryParentSkew(input: LoopQueryParentSkewInput): {
  readonly validatorVersion: typeof LOOP_QUERY_PARENT_SKEW_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryParentSkewDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid loop query parent skew input');
  }
  const maxRowsPerParent = parseNonNegativeBigInt(
    input.maxRowsPerParent,
    'loop query parent skew bound',
  );
  if (maxRowsPerParent < 1n) {
    throw new Error('invalid loop query parent skew bound');
  }

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = {
    validatorVersion: LOOP_QUERY_PARENT_SKEW_VERSION as typeof LOOP_QUERY_PARENT_SKEW_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
  if (!input.before.complete || !input.after.complete) return inconclusive;

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(compareStrings);
  const diagnostics: LoopQueryParentSkewDiagnostic[] = [];
  const maxRowsText = maxRowsPerParent.toString();

  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (
      !sameStringSet(
        previous.joins.map((join) => join.joinIdentity),
        current.joins.map((join) => join.joinIdentity),
      )
    ) {
      continue;
    }
    if (!sameStringSet(previous.parentIdentities, current.parentIdentities)) {
      return inconclusive;
    }

    const beforeRows = computePerParentRows(previous);
    const afterRows = computePerParentRows(current);
    if (!beforeRows || !afterRows) return inconclusive;
    if (beforeRows.totalRows !== afterRows.totalRows) continue;

    const sortedParents = [...current.parentIdentities].sort(compareStrings);
    const beforeTotalText = beforeRows.totalRows.toString();
    const afterTotalText = afterRows.totalRows.toString();
    for (const parentIdentity of sortedParents) {
      const beforeParentRows = beforeRows.byParent.get(parentIdentity)!;
      const afterParentRows = afterRows.byParent.get(parentIdentity)!;
      if (beforeParentRows <= maxRowsPerParent && afterParentRows > maxRowsPerParent) {
        diagnostics.push({
          code: 'parent-skew-exceeded',
          functionIdentity: current.functionIdentity,
          siteIdentity: current.siteIdentity,
          functionName: current.functionName,
          parentIdentity,
          maxRowsPerParent: maxRowsText,
          beforeParentRows: beforeParentRows.toString(),
          afterParentRows: afterParentRows.toString(),
          beforeTotalRows: beforeTotalText,
          afterTotalRows: afterTotalText,
          before: { file: previous.file, line: previous.line },
          after: { file: current.file, line: current.line },
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  diagnostics.sort((a, b) => {
    if (a.code !== 'parent-skew-exceeded' || b.code !== 'parent-skew-exceeded') return 0;
    return (
      compareStrings(a.functionIdentity, b.functionIdentity) ||
      compareStrings(a.siteIdentity, b.siteIdentity) ||
      compareStrings(a.parentIdentity, b.parentIdentity)
    );
  });

  return {
    validatorVersion: LOOP_QUERY_PARENT_SKEW_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
