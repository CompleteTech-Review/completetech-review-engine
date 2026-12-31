import type { DbtSnapshotDeletionSource as Source } from './dbt-snapshot-deletion-coverage.js';

export const DBT_SNAPSHOT_FRESHNESS_SOURCE_VERSION = '1.0.0';

export type DbtSnapshotUpdatedAt =
  | {
      readonly kind: 'column';
      readonly modelId: string;
      /** Null denotes an explicitly unversioned model. */
      readonly modelVersion: string | null;
      readonly columnName: string;
      readonly source: Source;
    }
  | { readonly kind: 'expression' | 'unresolved'; readonly source: Source };

export interface DbtSnapshotFreshnessNode {
  readonly unique_id: string;
  readonly resource_type: 'snapshot';
  readonly enabled: boolean;
  readonly strategy: string | null;
  readonly updated_at: DbtSnapshotUpdatedAt | null;
  readonly source: Source;
}

export interface DbtSnapshotFreshnessModel {
  readonly unique_id: string;
  readonly resource_type: 'model';
  readonly version: string | null;
  readonly source: Source;
  readonly outputs: {
    readonly complete: boolean;
    readonly columns: readonly { readonly name: string; readonly source: Source }[];
  } | null;
}

export interface DbtSnapshotFreshnessCapture {
  readonly complete: boolean;
  readonly snapshots: readonly DbtSnapshotFreshnessNode[];
  readonly models: readonly DbtSnapshotFreshnessModel[];
}

export interface DbtSnapshotFreshnessSourceInput {
  readonly before: DbtSnapshotFreshnessCapture;
  readonly after: DbtSnapshotFreshnessCapture;
}

interface BindingEvidence {
  readonly snapshotSources: readonly Source[];
  readonly strategy: string | null;
  readonly updated_at: DbtSnapshotUpdatedAt | null;
  readonly modelSource: Source | null;
  readonly columnSource: Source | null;
}

type Uncomparable =
  | 'duplicate-identity'
  | 'incomplete-capture'
  | 'disabled'
  | 'non-timestamp'
  | 'unresolved-reference'
  | 'unresolved-model';

export interface DbtSnapshotFreshnessSourceAssessment {
  readonly unique_id: string;
  readonly status:
    Uncomparable | 'missing-in-before' | 'missing-column' | 'binding-changed' | 'unchanged';
  readonly before: BindingEvidence;
  readonly after: BindingEvidence;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotFreshnessSourceReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_FRESHNESS_SOURCE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly DbtSnapshotFreshnessSourceAssessment[];
}

const ITEM_LIMIT = 1000;
const record = (value: unknown): boolean =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const bounded = (value: unknown): boolean => Array.isArray(value) && value.length <= ITEM_LIMIT;
const validId = (value: unknown): boolean =>
  typeof value === 'string' &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');
const validVersion = (value: unknown): boolean =>
  value === null ||
  (typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,255}$/.test(value));
const validName = (value: unknown): boolean =>
  typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_$]{0,255}$/.test(value);

function fail(): never {
  throw new Error('invalid normalized input');
}

function location(value: Source): Source {
  if (
    !record(value) ||
    typeof value.file !== 'string' ||
    !/^[A-Za-z0-9_./-]{1,256}$/.test(value.file) ||
    !value.file.split('/').every((part) => part && part !== '.' && part !== '..') ||
    !Number.isSafeInteger(value.line) ||
    value.line < 1
  )
    fail();
  return { file: value.file, line: value.line };
}

function normalizeReference(ref: DbtSnapshotUpdatedAt | null): DbtSnapshotUpdatedAt | null {
  if (ref === null) return null;
  if (!record(ref)) fail();
  const source = location(ref.source);
  if (ref.kind === 'expression' || ref.kind === 'unresolved') return { kind: ref.kind, source };
  if (
    ref.kind !== 'column' ||
    !validId(ref.modelId) ||
    !validVersion(ref.modelVersion) ||
    !validName(ref.columnName)
  )
    fail();
  return {
    kind: 'column',
    modelId: ref.modelId,
    modelVersion: ref.modelVersion,
    columnName: ref.columnName,
    source,
  };
}

const modelKey = (id: string, version: string | null) => JSON.stringify([id, version]);

interface ModelIndex {
  source: Source;
  complete: boolean;
  columns: Map<string, Source | null>;
}

function indexCapture(capture: DbtSnapshotFreshnessCapture) {
  if (
    !record(capture) ||
    typeof capture.complete !== 'boolean' ||
    !bounded(capture.snapshots) ||
    !bounded(capture.models)
  )
    fail();

  const snapshots = new Map<string, DbtSnapshotFreshnessNode[]>();
  for (const node of capture.snapshots) {
    if (
      !record(node) ||
      !validId(node.unique_id) ||
      node.resource_type !== 'snapshot' ||
      typeof node.enabled !== 'boolean' ||
      (node.strategy !== null && !validName(node.strategy))
    )
      fail();
    const entries = snapshots.get(node.unique_id) ?? [];
    entries.push({
      unique_id: node.unique_id,
      resource_type: 'snapshot',
      enabled: node.enabled,
      strategy: node.strategy,
      updated_at: normalizeReference(node.updated_at),
      source: location(node.source),
    });
    snapshots.set(node.unique_id, entries);
  }

  // A null entry marks an ambiguous identity. Missing keys represent absence.
  const models = new Map<string, ModelIndex | null>();
  for (const model of capture.models) {
    if (
      !record(model) ||
      !validId(model.unique_id) ||
      model.resource_type !== 'model' ||
      !validVersion(model.version)
    )
      fail();
    const source = location(model.source);
    const columns = new Map<string, Source | null>();
    const outputs = model.outputs;
    if (outputs !== null) {
      if (!record(outputs) || typeof outputs.complete !== 'boolean' || !bounded(outputs.columns))
        fail();
      for (const column of outputs.columns) {
        if (!record(column) || !validName(column.name)) fail();
        const columnSource = location(column.source);
        columns.set(column.name, columns.has(column.name) ? null : columnSource);
      }
    }
    const key = modelKey(model.unique_id, model.version);
    models.set(
      key,
      models.has(key) ? null : { source, complete: outputs?.complete ?? false, columns },
    );
  }
  return { complete: capture.complete, snapshots, models };
}

function resolve(
  capture: ReturnType<typeof indexCapture>,
  entries: DbtSnapshotFreshnessNode[],
): {
  evidence: BindingEvidence;
  problem: Uncomparable | null;
} {
  const node = entries.length === 1 ? entries[0] : undefined;
  const ref = node?.updated_at;
  const model =
    ref?.kind === 'column'
      ? capture.models.get(modelKey(ref.modelId, ref.modelVersion))
      : undefined;
  const column = ref?.kind === 'column' ? model?.columns.get(ref.columnName) : undefined;
  const evidence: BindingEvidence = {
    snapshotSources: entries
      .map((entry) => entry.source)
      .sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1)),
    strategy: node?.strategy ?? null,
    updated_at: ref ?? null,
    modelSource: model?.source ?? null,
    columnSource: column ?? null,
  };

  let problem: Uncomparable | null = null;
  if (!node) problem = 'duplicate-identity';
  else if (!capture.complete || node.strategy === null) problem = 'incomplete-capture';
  else if (!node.enabled) problem = 'disabled';
  else if (node.strategy !== 'timestamp') problem = 'non-timestamp';
  else if (ref?.kind !== 'column') problem = 'unresolved-reference';
  else if (model === null || column === null) problem = 'duplicate-identity';
  else if (!model) problem = 'unresolved-model';
  else if (!model.complete) problem = 'incomplete-capture';
  return { evidence, problem };
}

function compare(
  before: BindingEvidence,
  after: BindingEvidence,
): DbtSnapshotFreshnessSourceAssessment['status'] {
  const prior = before.updated_at;
  const current = after.updated_at;
  if (prior?.kind !== 'column' || current?.kind !== 'column') return 'unresolved-reference';
  if (!before.columnSource) return 'missing-in-before';
  if (!after.columnSource) return 'missing-column';
  return prior.modelId === current.modelId &&
    prior.modelVersion === current.modelVersion &&
    prior.columnName === current.columnName
    ? 'unchanged'
    : 'binding-changed';
}

/** Compare retained snapshots using only caller-resolved bindings and model outputs. */
export function reviewDbtSnapshotFreshnessSources(
  input: DbtSnapshotFreshnessSourceInput,
): DbtSnapshotFreshnessSourceReport {
  if (!record(input)) fail();
  const before = indexCapture(input.before);
  const after = indexCapture(input.after);
  const assessments: DbtSnapshotFreshnessSourceAssessment[] = [];
  for (const unique_id of [...before.snapshots.keys()].sort()) {
    const retained = after.snapshots.get(unique_id);
    if (!retained) continue;
    const prior = resolve(before, before.snapshots.get(unique_id)!);
    const current = resolve(after, retained);
    assessments.push({
      unique_id,
      status: prior.problem ?? current.problem ?? compare(prior.evidence, current.evidence),
      before: prior.evidence,
      after: current.evidence,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: DBT_SNAPSHOT_FRESHNESS_SOURCE_VERSION,
    evidenceLevel: 'model_inferred',
    assessments,
  };
}
