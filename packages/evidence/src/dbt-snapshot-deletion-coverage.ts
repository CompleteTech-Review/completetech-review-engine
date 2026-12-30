/** Offline comparison of explicit dbt snapshot deletion requirements and caller observations. */
export const DBT_SNAPSHOT_DELETION_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;

export interface DbtSnapshotDeletionRequirement {
  readonly unique_id: string;
}

export interface DbtSnapshotDeletionSource {
  readonly file: string;
  readonly line: number;
}

export interface DbtSnapshotDeletionPathObservation {
  readonly unique_id: string;
  readonly path: string;
  readonly currentRowsCovered: boolean;
  /** null means the caller cannot establish whether historical rows are covered. */
  readonly historicalRowsCovered: boolean | null;
  readonly source: DbtSnapshotDeletionSource;
}

export interface DbtSnapshotDeletionCoverageInput {
  /** False means absence of an observation cannot establish that the path is missing. */
  readonly evidenceComplete: boolean;
  readonly requirements: readonly DbtSnapshotDeletionRequirement[];
  readonly observations: readonly DbtSnapshotDeletionPathObservation[];
}

export type DbtSnapshotDeletionStatus =
  | 'covered'
  | 'current-only'
  | 'missing-path'
  | 'unknown-history'
  | 'unknown-evidence'
  | 'no-current-coverage'
  | 'conflicting-records';

export interface DbtSnapshotDeletionAssessment {
  readonly unique_id: string;
  readonly status: DbtSnapshotDeletionStatus;
  readonly paths: readonly string[];
  readonly sources: readonly DbtSnapshotDeletionSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotDeletionCoverageReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_DELETION_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly DbtSnapshotDeletionAssessment[];
}

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
};
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  ID_PATTERN.test(value) &&
  !value.split('/').some((part) => !part || part === '.' || part === '..');
const validSource = (value: unknown): value is DbtSnapshotDeletionSource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;

/** Matches exact dbt unique IDs; names, enabled state, and invalidation state are not deletion evidence. */
export function reviewDbtSnapshotDeletionCoverage(
  input: DbtSnapshotDeletionCoverageInput,
): DbtSnapshotDeletionCoverageReport {
  if (
    !record(input) ||
    typeof input.evidenceComplete !== 'boolean' ||
    !dense(input.requirements) ||
    !dense(input.observations) ||
    input.requirements.length > ITEM_LIMIT ||
    input.observations.length > ITEM_LIMIT
  )
    fail();

  const required = new Set<string>();
  for (const item of input.requirements) {
    if (!record(item) || !validId(item.unique_id) || required.has(item.unique_id)) fail();
    required.add(item.unique_id);
  }

  const observed = new Map<string, DbtSnapshotDeletionPathObservation[]>();
  for (const item of input.observations) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      typeof item.path !== 'string' ||
      !FILE_PATTERN.test(item.path) ||
      typeof item.currentRowsCovered !== 'boolean' ||
      (item.historicalRowsCovered !== null && typeof item.historicalRowsCovered !== 'boolean') ||
      !validSource(item.source)
    )
      fail();
    const normalized = {
      unique_id: item.unique_id,
      path: item.path,
      currentRowsCovered: item.currentRowsCovered,
      historicalRowsCovered: item.historicalRowsCovered,
      source: { file: item.source.file, line: item.source.line },
    };
    const entries = observed.get(item.unique_id) ?? [];
    entries.push(normalized);
    observed.set(item.unique_id, entries);
  }

  const assessments = [...required].sort(compareText).map((unique_id) => {
    const entries = observed.get(unique_id) ?? [];
    const signatures = new Set(
      entries.map((entry) =>
        JSON.stringify([entry.path, entry.currentRowsCovered, entry.historicalRowsCovered]),
      ),
    );
    const sources = entries
      .map(({ source }) => ({ ...source }))
      .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
    const paths = [...new Set(entries.map(({ path }) => path))].sort(compareText);
    let status: DbtSnapshotDeletionStatus;
    if (signatures.size > 1) status = 'conflicting-records';
    else if (entries.length === 0)
      status = input.evidenceComplete ? 'missing-path' : 'unknown-evidence';
    else if (!input.evidenceComplete) status = 'unknown-evidence';
    else if (!entries[0]!.currentRowsCovered) status = 'no-current-coverage';
    else if (entries[0]!.historicalRowsCovered === null) status = 'unknown-history';
    else if (!entries[0]!.historicalRowsCovered) status = 'current-only';
    else status = 'covered';
    return { unique_id, status, paths, sources, evidenceLevel: 'model_inferred' as const };
  });

  return {
    validatorVersion: DBT_SNAPSHOT_DELETION_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
  };
}
