/** Offline comparison of effective dbt snapshot hard-delete modes across manifests. */
export const DBT_SNAPSHOT_HISTORY_WINDOW_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;
const MODES = ['ignore', 'invalidate', 'new_record'] as const;

export type DbtSnapshotHardDeleteMode = (typeof MODES)[number];

export interface DbtSnapshotHistorySource {
  readonly file: string;
  readonly line: number;
}

export interface DbtSnapshotHistoryNode {
  readonly unique_id: string;
  readonly enabled: boolean;
  /** Explicit resolved dbt hard_deletes mode. Legacy invalidate_hard_deletes is inconclusive. */
  readonly hard_deletes?: string | null;
  readonly invalidate_hard_deletes?: boolean;
  readonly source: DbtSnapshotHistorySource;
}

export interface DbtSnapshotHistoryManifest {
  readonly nodes: readonly DbtSnapshotHistoryNode[];
}

export interface DbtSnapshotHistoryWindowInput {
  readonly before: DbtSnapshotHistoryManifest;
  readonly after: DbtSnapshotHistoryManifest;
}

export type DbtSnapshotHistoryWindowStatus =
  | 'distinct-record-lost'
  | 'deletion-tracking-lost'
  | 'deletion-tracking-enabled'
  | 'unchanged'
  | 'reverse-transition'
  | 'disabled'
  | 'inconclusive';

export interface DbtSnapshotHistoryWindowAssessment {
  readonly unique_id: string;
  readonly status: DbtSnapshotHistoryWindowStatus;
  readonly beforeMode: DbtSnapshotHardDeleteMode | null;
  readonly afterMode: DbtSnapshotHardDeleteMode | null;
  readonly beforeSource: DbtSnapshotHistorySource;
  readonly afterSource: DbtSnapshotHistorySource;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotHistoryWindowReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_HISTORY_WINDOW_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly DbtSnapshotHistoryWindowAssessment[];
}

const fail = (): never => {
  throw new Error('invalid dbt snapshot history-window input');
};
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
const validSource = (value: unknown): value is DbtSnapshotHistorySource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeManifest(value: unknown): Map<string, DbtSnapshotHistoryNode> {
  if (!record(value) || !dense(value.nodes) || value.nodes.length > ITEM_LIMIT) fail();
  const manifest = value as Record<string, unknown>;
  const nodes = new Map<string, DbtSnapshotHistoryNode>();
  for (const node of manifest.nodes as readonly unknown[]) {
    if (
      !record(node) ||
      !validId(node.unique_id) ||
      typeof node.enabled !== 'boolean' ||
      (node.hard_deletes !== undefined &&
        node.hard_deletes !== null &&
        typeof node.hard_deletes !== 'string') ||
      (node.invalidate_hard_deletes !== undefined &&
        typeof node.invalidate_hard_deletes !== 'boolean') ||
      !validSource(node.source) ||
      nodes.has(node.unique_id)
    )
      fail();
    const candidate = node as Record<string, unknown>;
    nodes.set(candidate.unique_id as string, {
      unique_id: candidate.unique_id as string,
      enabled: candidate.enabled as boolean,
      ...(candidate.hard_deletes !== undefined
        ? { hard_deletes: candidate.hard_deletes as string | null }
        : {}),
      ...(candidate.invalidate_hard_deletes !== undefined
        ? { invalidate_hard_deletes: candidate.invalidate_hard_deletes as boolean }
        : {}),
      source: {
        file: (candidate.source as DbtSnapshotHistorySource).file,
        line: (candidate.source as DbtSnapshotHistorySource).line,
      },
    });
  }
  return nodes;
}

const resolvedMode = (node: DbtSnapshotHistoryNode): DbtSnapshotHardDeleteMode | null =>
  typeof node.hard_deletes === 'string' && MODES.some((mode) => mode === node.hard_deletes)
    ? (node.hard_deletes as DbtSnapshotHardDeleteMode)
    : null;

/** Compares explicit hard-delete modes on retained snapshots. */
export function reviewDbtSnapshotHistoryWindow(
  input: DbtSnapshotHistoryWindowInput,
): DbtSnapshotHistoryWindowReport {
  if (!record(input)) fail();
  const before = normalizeManifest(input.before);
  const after = normalizeManifest(input.after);
  const ids = [...before.keys()].filter((id) => after.has(id)).sort(compareText);
  const assessments = ids.map((unique_id) => {
    const prior = before.get(unique_id)!;
    const current = after.get(unique_id)!;
    const beforeMode = resolvedMode(prior);
    const afterMode = resolvedMode(current);
    let status: DbtSnapshotHistoryWindowStatus;
    if (!prior.enabled || !current.enabled) status = 'disabled';
    else if (beforeMode === null || afterMode === null) status = 'inconclusive';
    else if (beforeMode === afterMode) status = 'unchanged';
    else if (beforeMode === 'new_record') status = 'distinct-record-lost';
    else if (afterMode === 'ignore') status = 'deletion-tracking-lost';
    else if (beforeMode === 'ignore') status = 'deletion-tracking-enabled';
    else if (beforeMode === 'invalidate' && afterMode === 'new_record')
      status = 'reverse-transition';
    else throw new Error('unhandled dbt snapshot hard-delete transition');
    return {
      unique_id,
      status,
      beforeMode,
      afterMode,
      beforeSource: { ...prior.source },
      afterSource: { ...current.source },
      evidenceLevel: 'model_inferred' as const,
    };
  });
  return {
    validatorVersion: DBT_SNAPSHOT_HISTORY_WINDOW_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
  };
}
