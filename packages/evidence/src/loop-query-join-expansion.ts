/** Compares caller-confirmed sibling collection joins; it does not inspect or execute queries. */
export const LOOP_QUERY_JOIN_EXPANSION_VERSION = '1.0.0';

export interface LoopQueryJoinExpansionJoin {
  readonly joinIdentity: string;
  readonly kind: 'left' | 'inner' | 'right' | 'full';
  readonly relationship: 'one-to-many' | 'one-to-one';
  readonly correlation: 'independent' | 'unknown';
  /** Exact child count for each parent, in the same stable parent order. */
  readonly cardinalities: readonly number[];
}

export interface LoopQueryJoinExpansionSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly joins: readonly LoopQueryJoinExpansionJoin[];
}

export interface LoopQueryJoinExpansionSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryJoinExpansionSite[];
}

export interface LoopQueryJoinExpansionInput {
  readonly before: LoopQueryJoinExpansionSnapshot;
  readonly after: LoopQueryJoinExpansionSnapshot;
  readonly parentCount: number | null;
}

interface JoinEstimate {
  readonly joinedRows: number;
  readonly collectionRows: readonly { readonly joinIdentity: string; readonly rows: number }[];
}

export type LoopQueryJoinExpansionDiagnostic =
  | {
      readonly code: 'join-expansion-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: JoinEstimate & { readonly file: string; readonly line: number };
      readonly after: JoinEstimate & { readonly file: string; readonly line: number };
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const JOIN_LIMIT = 100;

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
  value: LoopQueryJoinExpansionSnapshot,
): Map<string, LoopQueryJoinExpansionSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query join expansion inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('oversized loop query join expansion inventory');

  const sites = new Map<string, LoopQueryJoinExpansionSite>();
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
      !Array.isArray(site.joins) ||
      site.joins.length < 2 ||
      site.joins.length > JOIN_LIMIT
    )
      throw new Error('invalid loop query join expansion site');

    const joinIds = new Set<string>();
    const joins: LoopQueryJoinExpansionJoin[] = site.joins.map(
      (join: LoopQueryJoinExpansionJoin) => {
        if (
          !join ||
          typeof join !== 'object' ||
          Array.isArray(join) ||
          !validText(join.joinIdentity, 512) ||
          !['left', 'inner', 'right', 'full'].includes(join.kind) ||
          !['one-to-many', 'one-to-one'].includes(join.relationship) ||
          !['independent', 'unknown'].includes(join.correlation) ||
          !Array.isArray(join.cardinalities) ||
          join.cardinalities.length > 100_000 ||
          join.cardinalities.some((count: number) => !Number.isSafeInteger(count) || count < 0) ||
          (join.relationship === 'one-to-one' &&
            join.cardinalities.some((count: number) => count > 1))
        )
          throw new Error('invalid loop query join expansion join');
        if (joinIds.has(join.joinIdentity))
          throw new Error('duplicate loop query join expansion join');
        joinIds.add(join.joinIdentity);
        return { ...join, cardinalities: [...join.cardinalities] };
      },
    );

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query join expansion site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query join expansion function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site, joins });
  }
  return sites;
}

function estimate(site: LoopQueryJoinExpansionSite, parentCount: number): JoinEstimate | null {
  if (site.joins.some((join) => join.kind !== 'left' || join.correlation !== 'independent'))
    return null;
  const collectionRows = site.joins
    .map((join) => ({
      joinIdentity: join.joinIdentity,
      rows: join.cardinalities.reduce((total, count) => {
        const next = total + count;
        if (!Number.isSafeInteger(next)) throw new Error('unsafe loop query collection row total');
        return next;
      }, 0),
    }))
    .sort((a, b) => a.joinIdentity.localeCompare(b.joinIdentity));

  let joinedRows = 0;
  for (let parent = 0; parent < parentCount; parent += 1) {
    let product = 1;
    for (const join of site.joins) {
      product *= Math.max(1, join.cardinalities[parent]!);
      if (!Number.isSafeInteger(product)) throw new Error('unsafe loop query join product');
    }
    joinedRows += product;
    if (!Number.isSafeInteger(joinedRows)) throw new Error('unsafe loop query joined row total');
  }
  return { joinedRows, collectionRows };
}

/** Caller confirms join semantics, independent siblings, stable identities and exact cardinalities. */
export function compareLoopQueryJoinExpansion(input: LoopQueryJoinExpansionInput): {
  readonly validatorVersion: typeof LOOP_QUERY_JOIN_EXPANSION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryJoinExpansionDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query join expansion input');
  if (
    input.parentCount !== null &&
    (!Number.isSafeInteger(input.parentCount) || input.parentCount < 0)
  )
    throw new Error('invalid loop query parent count');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = {
    validatorVersion: LOOP_QUERY_JOIN_EXPANSION_VERSION as typeof LOOP_QUERY_JOIN_EXPANSION_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
  if (!input.before.complete || !input.after.complete || input.parentCount === null)
    return inconclusive;

  const parentCount = input.parentCount;
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryJoinExpansionDiagnostic[] = [];
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (
      previous.joins.length !== current.joins.length ||
      previous.joins.some(
        (join) => !current.joins.some((candidate) => candidate.joinIdentity === join.joinIdentity),
      )
    )
      continue;
    if (
      [...previous.joins, ...current.joins].some(
        (join) => join.kind !== 'left' || join.correlation !== 'independent',
      ) ||
      [...previous.joins, ...current.joins].some(
        (join) => join.cardinalities.length !== parentCount,
      )
    )
      return inconclusive;
    const beforeEstimate = estimate(previous, parentCount);
    const afterEstimate = estimate(current, parentCount);
    if (!beforeEstimate || !afterEstimate) return inconclusive;
    if (afterEstimate.joinedRows <= beforeEstimate.joinedRows) continue;
    diagnostics.push({
      code: 'join-expansion-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: { ...beforeEstimate, file: previous.file, line: previous.line },
      after: { ...afterEstimate, file: current.file, line: current.line },
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: LOOP_QUERY_JOIN_EXPANSION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
