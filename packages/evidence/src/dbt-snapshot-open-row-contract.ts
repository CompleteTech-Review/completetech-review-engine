/** Offline comparison of dbt snapshot open-row conventions and direct consumer predicates. */
export const DBT_SNAPSHOT_OPEN_ROW_CONTRACT_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const LITERAL_LIMIT = 128;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;
const COLUMN_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export interface DbtSnapshotOpenRowSource {
  readonly file: string;
  readonly line: number;
}

export type DbtSnapshotOpenRowRepresentation =
  | { readonly kind: 'null' }
  | { readonly kind: 'sentinel'; readonly value: string }
  | { readonly kind: 'unknown' };

export type DbtSnapshotConsumerPredicateKind =
  | { readonly kind: 'is_null' }
  | { readonly kind: 'equals'; readonly value: string }
  | { readonly kind: 'unknown' };

export interface DbtSnapshotOpenRowProducer {
  readonly unique_id: string;
  readonly enabled: boolean;
  readonly validToColumn: string;
  readonly openRow: DbtSnapshotOpenRowRepresentation;
  readonly source: DbtSnapshotOpenRowSource;
}

export interface DbtSnapshotOpenRowConsumer {
  readonly unique_id: string;
  readonly snapshot_id: string;
  readonly column: string;
  readonly predicate: DbtSnapshotConsumerPredicateKind;
  readonly source: DbtSnapshotOpenRowSource;
}

export interface DbtSnapshotOpenRowCapture {
  /** False means absence of a consumer cannot establish unchanged contract coverage. */
  readonly lineageComplete: boolean;
  readonly snapshots: readonly DbtSnapshotOpenRowProducer[];
  readonly consumers: readonly DbtSnapshotOpenRowConsumer[];
}

export interface DbtSnapshotOpenRowContractInput {
  readonly before: DbtSnapshotOpenRowCapture;
  readonly after: DbtSnapshotOpenRowCapture;
}

export type DbtSnapshotOpenRowContractStatus =
  | 'contract-broken'
  | 'synchronized-migration'
  | 'contract-aligned'
  | 'preexisting-mismatch'
  | 'unchanged'
  | 'consumer-removed'
  | 'consumer-added'
  | 'unknown-expression'
  | 'incomplete-lineage'
  | 'disabled';

export interface DbtSnapshotOpenRowContractAssessment {
  readonly snapshotId: string;
  readonly consumerId: string | null;
  readonly column: string;
  readonly status: DbtSnapshotOpenRowContractStatus;
  readonly beforeOpenRow: DbtSnapshotOpenRowRepresentation;
  readonly afterOpenRow: DbtSnapshotOpenRowRepresentation;
  readonly beforePredicate: DbtSnapshotConsumerPredicateKind | null;
  readonly afterPredicate: DbtSnapshotConsumerPredicateKind | null;
  readonly beforeProducerSource: DbtSnapshotOpenRowSource;
  readonly afterProducerSource: DbtSnapshotOpenRowSource;
  readonly beforeConsumerSource: DbtSnapshotOpenRowSource | null;
  readonly afterConsumerSource: DbtSnapshotOpenRowSource | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotOpenRowContractReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_OPEN_ROW_CONTRACT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly lineageComplete: boolean;
  readonly assessments: readonly DbtSnapshotOpenRowContractAssessment[];
}

const fail = (): never => {
  throw new Error('invalid dbt snapshot open-row contract input');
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
const validColumn = (value: unknown): value is string =>
  typeof value === 'string' && COLUMN_PATTERN.test(value);
const validLiteral = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= LITERAL_LIMIT &&
  value.trim().length > 0;
const validSource = (value: unknown): value is DbtSnapshotOpenRowSource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeOpenRow(value: unknown): DbtSnapshotOpenRowRepresentation {
  if (!record(value)) fail();
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'null') return { kind: 'null' };
  if (candidate.kind === 'unknown') return { kind: 'unknown' };
  if (candidate.kind === 'sentinel' && validLiteral(candidate.value)) {
    return { kind: 'sentinel', value: candidate.value };
  }
  return fail();
}

function normalizePredicate(value: unknown): DbtSnapshotConsumerPredicateKind {
  if (!record(value)) fail();
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'is_null') return { kind: 'is_null' };
  if (candidate.kind === 'unknown') return { kind: 'unknown' };
  if (candidate.kind === 'equals' && validLiteral(candidate.value)) {
    return { kind: 'equals', value: candidate.value };
  }
  return fail();
}

const cloneOpenRow = (value: DbtSnapshotOpenRowRepresentation): DbtSnapshotOpenRowRepresentation =>
  value.kind === 'sentinel' ? { kind: 'sentinel', value: value.value } : { kind: value.kind };

const clonePredicate = (
  value: DbtSnapshotConsumerPredicateKind,
): DbtSnapshotConsumerPredicateKind =>
  value.kind === 'equals' ? { kind: 'equals', value: value.value } : { kind: value.kind };

const sameOpenRow = (
  a: DbtSnapshotOpenRowRepresentation,
  b: DbtSnapshotOpenRowRepresentation,
): boolean =>
  a.kind === b.kind && (a.kind !== 'sentinel' || (b.kind === 'sentinel' && a.value === b.value));

const samePredicate = (
  a: DbtSnapshotConsumerPredicateKind,
  b: DbtSnapshotConsumerPredicateKind,
): boolean =>
  a.kind === b.kind && (a.kind !== 'equals' || (b.kind === 'equals' && a.value === b.value));

const matchesOpenRow = (
  openRow: DbtSnapshotOpenRowRepresentation,
  predicate: DbtSnapshotConsumerPredicateKind,
): boolean | null => {
  if (openRow.kind === 'unknown' || predicate.kind === 'unknown') return null;
  if (openRow.kind === 'null') return predicate.kind === 'is_null';
  return predicate.kind === 'equals' && predicate.value === openRow.value;
};

interface NormalizedCapture {
  readonly lineageComplete: boolean;
  readonly snapshots: Map<string, DbtSnapshotOpenRowProducer>;
  readonly consumersBySnapshot: Map<string, DbtSnapshotOpenRowConsumer[]>;
}

function normalizeCapture(value: unknown): NormalizedCapture {
  if (
    !record(value) ||
    typeof value.lineageComplete !== 'boolean' ||
    !dense(value.snapshots) ||
    !dense(value.consumers) ||
    value.snapshots.length > ITEM_LIMIT ||
    value.consumers.length > ITEM_LIMIT
  )
    fail();

  const capture = value as Record<string, unknown>;
  const snapshots = new Map<string, DbtSnapshotOpenRowProducer>();
  for (const item of capture.snapshots as readonly unknown[]) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      typeof item.enabled !== 'boolean' ||
      !validColumn(item.validToColumn) ||
      !validSource(item.source) ||
      snapshots.has(item.unique_id)
    )
      fail();
    const candidate = item as Record<string, unknown>;
    const source = candidate.source as DbtSnapshotOpenRowSource;
    snapshots.set(candidate.unique_id as string, {
      unique_id: candidate.unique_id as string,
      enabled: candidate.enabled as boolean,
      validToColumn: candidate.validToColumn as string,
      openRow: normalizeOpenRow(candidate.openRow),
      source: { file: source.file, line: source.line },
    });
  }

  const seenConsumers = new Set<string>();
  const consumersBySnapshot = new Map<string, DbtSnapshotOpenRowConsumer[]>();
  for (const item of capture.consumers as readonly unknown[]) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      !validId(item.snapshot_id) ||
      !validColumn(item.column) ||
      !validSource(item.source)
    )
      fail();
    const candidate = item as Record<string, unknown>;
    const key = JSON.stringify([candidate.unique_id, candidate.snapshot_id, candidate.column]);
    if (seenConsumers.has(key)) fail();
    seenConsumers.add(key);
    const source = candidate.source as DbtSnapshotOpenRowSource;
    const normalized: DbtSnapshotOpenRowConsumer = {
      unique_id: candidate.unique_id as string,
      snapshot_id: candidate.snapshot_id as string,
      column: candidate.column as string,
      predicate: normalizePredicate(candidate.predicate),
      source: { file: source.file, line: source.line },
    };
    const list = consumersBySnapshot.get(normalized.snapshot_id) ?? [];
    list.push(normalized);
    consumersBySnapshot.set(normalized.snapshot_id, list);
  }

  return {
    lineageComplete: capture.lineageComplete as boolean,
    snapshots,
    consumersBySnapshot,
  };
}

/**
 * Compares caller-normalized dbt snapshot open-row conventions with direct consumer predicates.
 * Matching is exact on snapshot ID, validity column, and literal value with no SQL execution,
 * dialect conversion, or backfill assumptions.
 */
export function reviewDbtSnapshotOpenRowContract(
  input: DbtSnapshotOpenRowContractInput,
): DbtSnapshotOpenRowContractReport {
  if (!record(input)) fail();
  const before = normalizeCapture(input.before);
  const after = normalizeCapture(input.after);
  const lineageComplete = before.lineageComplete && after.lineageComplete;

  const snapshotIds = [...before.snapshots.keys()]
    .filter((id) => after.snapshots.has(id))
    .sort(compareText);

  const assessments: DbtSnapshotOpenRowContractAssessment[] = [];

  for (const snapshotId of snapshotIds) {
    const beforeSnap = before.snapshots.get(snapshotId)!;
    const afterSnap = after.snapshots.get(snapshotId)!;

    const beforeBound = new Map<string, DbtSnapshotOpenRowConsumer>();
    for (const item of before.consumersBySnapshot.get(snapshotId) ?? []) {
      if (item.column === beforeSnap.validToColumn) beforeBound.set(item.unique_id, item);
    }

    const afterBound = new Map<string, DbtSnapshotOpenRowConsumer>();
    for (const item of after.consumersBySnapshot.get(snapshotId) ?? []) {
      if (item.column === afterSnap.validToColumn) afterBound.set(item.unique_id, item);
    }

    const consumerIds = [...new Set([...beforeBound.keys(), ...afterBound.keys()])].sort(
      compareText,
    );

    if (consumerIds.length === 0) {
      if (!lineageComplete) {
        assessments.push({
          snapshotId,
          consumerId: null,
          column: afterSnap.validToColumn,
          status: 'incomplete-lineage',
          beforeOpenRow: cloneOpenRow(beforeSnap.openRow),
          afterOpenRow: cloneOpenRow(afterSnap.openRow),
          beforePredicate: null,
          afterPredicate: null,
          beforeProducerSource: { ...beforeSnap.source },
          afterProducerSource: { ...afterSnap.source },
          beforeConsumerSource: null,
          afterConsumerSource: null,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    for (const consumerId of consumerIds) {
      const beforeConsumer = beforeBound.get(consumerId) ?? null;
      const afterConsumer = afterBound.get(consumerId) ?? null;
      const column = afterConsumer?.column ?? beforeConsumer?.column ?? afterSnap.validToColumn;

      let status: DbtSnapshotOpenRowContractStatus;
      if (!beforeSnap.enabled || !afterSnap.enabled) {
        status = 'disabled';
      } else if (!beforeConsumer || !afterConsumer) {
        if (!lineageComplete) status = 'incomplete-lineage';
        else if (!afterConsumer) status = 'consumer-removed';
        else status = 'consumer-added';
      } else {
        const beforeMatch = matchesOpenRow(beforeSnap.openRow, beforeConsumer.predicate);
        const afterMatch = matchesOpenRow(afterSnap.openRow, afterConsumer.predicate);
        if (beforeMatch === null || afterMatch === null) status = 'unknown-expression';
        else if (beforeMatch && !afterMatch) status = 'contract-broken';
        else if (beforeMatch && afterMatch) {
          status =
            !sameOpenRow(beforeSnap.openRow, afterSnap.openRow) ||
            !samePredicate(beforeConsumer.predicate, afterConsumer.predicate)
              ? 'synchronized-migration'
              : 'unchanged';
        } else if (!beforeMatch && afterMatch) status = 'contract-aligned';
        else status = 'preexisting-mismatch';
      }

      assessments.push({
        snapshotId,
        consumerId,
        column,
        status,
        beforeOpenRow: cloneOpenRow(beforeSnap.openRow),
        afterOpenRow: cloneOpenRow(afterSnap.openRow),
        beforePredicate: beforeConsumer ? clonePredicate(beforeConsumer.predicate) : null,
        afterPredicate: afterConsumer ? clonePredicate(afterConsumer.predicate) : null,
        beforeProducerSource: { ...beforeSnap.source },
        afterProducerSource: { ...afterSnap.source },
        beforeConsumerSource: beforeConsumer ? { ...beforeConsumer.source } : null,
        afterConsumerSource: afterConsumer ? { ...afterConsumer.source } : null,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    validatorVersion: DBT_SNAPSHOT_OPEN_ROW_CONTRACT_VERSION,
    evidenceLevel: 'model_inferred',
    lineageComplete,
    assessments,
  };
}
