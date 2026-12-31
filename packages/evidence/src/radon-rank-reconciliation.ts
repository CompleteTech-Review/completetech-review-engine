/** Reconciles caller supplied Radon ranks against numeric observations and a revisioned band table. */
export const RADON_RANK_RECONCILIATION_VERSION = '1.0.0';
const RECORD_LIMIT = 100_000;
const STRING_LIMIT = 512;

export interface RadonRankObservation {
  readonly path: string;
  /** Radon's qualified function or method identity, including its containing class. */
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly complexity: number;
}
export interface RadonRankClaim extends Omit<RadonRankObservation, 'complexity'> {
  readonly rank: string;
}
export interface RadonRankBand {
  readonly rank: string;
  readonly min: number;
  readonly max?: number;
}
export interface RadonRankTable {
  readonly revision: string;
  readonly bands: readonly RadonRankBand[];
}
export interface RadonRankReconciliationInput {
  readonly observations: readonly RadonRankObservation[];
  readonly suppliedRanks: readonly RadonRankClaim[];
  readonly rankTable: RadonRankTable;
}
export interface RadonRankIssue {
  readonly path: string;
  readonly identity: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly suppliedRank?: string;
  readonly computedRank?: string;
  readonly reason?:
    | 'missing-rank'
    | 'uncovered-complexity'
    | 'multiple-ranks'
    | 'overlapping-bands'
    | 'unmatched-rank';
  readonly evidenceLevel: 'static_tool';
}

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= STRING_LIMIT &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function validObservation(value: unknown): value is RadonRankObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as RadonRankObservation;
  return (
    text(item.path) &&
    /^[A-Za-z0-9_@./-]+$/u.test(item.path) &&
    item.path.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
    text(item.name) &&
    Number.isSafeInteger(item.line) &&
    item.line > 0 &&
    Number.isSafeInteger(item.column) &&
    item.column >= 0 &&
    Number.isSafeInteger(item.endLine) &&
    item.endLine >= item.line &&
    Number.isSafeInteger(item.endColumn) &&
    item.endColumn >= 0 &&
    (item.endLine !== item.line || item.endColumn >= item.column) &&
    Number.isSafeInteger(item.complexity) &&
    item.complexity >= 0 &&
    item.complexity <= 1_000_000
  );
}
function key(item: Omit<RadonRankObservation, 'complexity'>): string {
  return JSON.stringify([
    item.path,
    item.name,
    item.line,
    item.column,
    item.endLine,
    item.endColumn,
  ]);
}
function issue(item: RadonRankObservation, fields: Partial<RadonRankIssue> = {}): RadonRankIssue {
  return Object.freeze({
    path: item.path,
    identity: item.name,
    line: item.line,
    column: item.column,
    endLine: item.endLine,
    endColumn: item.endColumn,
    evidenceLevel: 'static_tool' as const,
    ...fields,
  });
}

/** Caller establishes that decoded observations, rank claims and revision are authentic and complete. */
export function reconcileRadonComplexityRanks(input: RadonRankReconciliationInput): {
  readonly validatorVersion: typeof RADON_RANK_RECONCILIATION_VERSION;
  readonly rankTableRevision: string;
  readonly evidenceLevel: 'static_tool';
  readonly contradictions: readonly RadonRankIssue[];
  readonly absentRanks: readonly RadonRankIssue[];
  readonly ambiguousMatches: readonly RadonRankIssue[];
} {
  const invalid = (): never => {
    throw new Error('invalid Radon rank reconciliation input');
  };
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.observations) ||
    input.observations.length > RECORD_LIMIT ||
    !Array.isArray(input.suppliedRanks) ||
    input.suppliedRanks.length > RECORD_LIMIT ||
    !input.rankTable ||
    typeof input.rankTable !== 'object' ||
    Array.isArray(input.rankTable) ||
    !text(input.rankTable.revision) ||
    !Array.isArray(input.rankTable.bands) ||
    input.rankTable.bands.length === 0 ||
    input.rankTable.bands.length > RECORD_LIMIT
  )
    return invalid();

  const bands = input.rankTable.bands;
  const rankNames = new Set<string>();
  for (const band of bands) {
    if (
      !band ||
      typeof band !== 'object' ||
      Array.isArray(band) ||
      !text(band.rank) ||
      rankNames.has(band.rank) ||
      !Number.isSafeInteger(band.min) ||
      band.min < 0 ||
      band.min > 1_000_000 ||
      (band.max !== undefined &&
        (!Number.isSafeInteger(band.max) || band.max < band.min || band.max > 1_000_000))
    )
      return invalid();
    rankNames.add(band.rank);
  }
  const observations = new Map<string, RadonRankObservation>();
  for (const item of input.observations) {
    if (!validObservation(item) || observations.has(key(item))) return invalid();
    observations.set(key(item), item);
  }
  const claims = new Map<string, RadonRankClaim[]>();
  for (const claim of input.suppliedRanks) {
    if (
      !claim ||
      typeof claim !== 'object' ||
      Array.isArray(claim) ||
      !text(claim.rank) ||
      !rankNames.has(claim.rank)
    )
      return invalid();
    const location = {
      path: claim.path,
      name: claim.name,
      line: claim.line,
      column: claim.column,
      endLine: claim.endLine,
      endColumn: claim.endColumn,
    };
    if (
      !text(location.path) ||
      !/^[A-Za-z0-9_@./-]+$/u.test(location.path) ||
      location.path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
      !text(location.name) ||
      !Number.isSafeInteger(location.line) ||
      location.line < 1 ||
      !Number.isSafeInteger(location.column) ||
      location.column < 0 ||
      !Number.isSafeInteger(location.endLine) ||
      location.endLine < location.line ||
      !Number.isSafeInteger(location.endColumn) ||
      location.endColumn < 0 ||
      (location.endLine === location.line && location.endColumn < location.column)
    )
      return invalid();
    const id = key(location);
    const matches = claims.get(id) ?? [];
    matches.push(claim);
    claims.set(id, matches);
  }

  const contradictions: RadonRankIssue[] = [];
  const absentRanks: RadonRankIssue[] = [];
  const ambiguousMatches: RadonRankIssue[] = [];
  for (const [id, observation] of observations) {
    const matching = claims.get(id) ?? [];
    if (matching.length === 0) {
      absentRanks.push(issue(observation, { reason: 'missing-rank' }));
      continue;
    }
    if (matching.length > 1) {
      ambiguousMatches.push(issue(observation, { reason: 'multiple-ranks' }));
      continue;
    }
    const applicable = bands.filter(
      (band) =>
        observation.complexity >= band.min &&
        (band.max === undefined || observation.complexity <= band.max),
    );
    if (applicable.length === 0) {
      absentRanks.push(
        issue(observation, { suppliedRank: matching[0]!.rank, reason: 'uncovered-complexity' }),
      );
    } else if (applicable.length > 1) {
      ambiguousMatches.push(
        issue(observation, { suppliedRank: matching[0]!.rank, reason: 'overlapping-bands' }),
      );
    } else if (matching[0]!.rank !== applicable[0]!.rank) {
      contradictions.push(
        issue(observation, { suppliedRank: matching[0]!.rank, computedRank: applicable[0]!.rank }),
      );
    }
  }
  for (const [id, matching] of claims) {
    if (!observations.has(id)) {
      const claim = matching[0]!;
      ambiguousMatches.push(
        Object.freeze({
          path: claim.path,
          identity: claim.name,
          line: claim.line,
          column: claim.column,
          endLine: claim.endLine,
          endColumn: claim.endColumn,
          suppliedRank: claim.rank,
          reason: 'unmatched-rank',
          evidenceLevel: 'static_tool',
        }),
      );
    }
  }
  const order = (a: RadonRankIssue, b: RadonRankIssue) => {
    const left = key({
      path: a.path,
      name: a.identity,
      line: a.line,
      column: a.column,
      endLine: a.endLine,
      endColumn: a.endColumn,
    });
    const right = key({
      path: b.path,
      name: b.identity,
      line: b.line,
      column: b.column,
      endLine: b.endLine,
      endColumn: b.endColumn,
    });
    return left < right ? -1 : left > right ? 1 : 0;
  };
  return Object.freeze({
    validatorVersion: RADON_RANK_RECONCILIATION_VERSION,
    rankTableRevision: input.rankTable.revision,
    evidenceLevel: 'static_tool',
    contradictions: Object.freeze(contradictions.sort(order)),
    absentRanks: Object.freeze(absentRanks.sort(order)),
    ambiguousMatches: Object.freeze(ambiguousMatches.sort(order)),
  });
}
