/** Offline comparison of declared dbt snapshot validity intervals for retained point-in-time consumers. */
export const DBT_SNAPSHOT_INTERVAL_OVERLAP_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const COLUMN_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;

export interface DbtSnapshotIntervalSource {
  readonly file: string;
  readonly line: number;
}

export interface DbtSnapshotIntervalSnapshot {
  readonly uniqueId: string;
  readonly enabled: boolean;
  readonly validFromColumn: string | null;
  readonly validToColumn: string | null;
  /** Declared inclusion of the snapshot's lower validity bound; null if unknown. */
  readonly lowerInclusive: boolean | null;
  /** Declared inclusion of the snapshot's upper validity bound; null if unknown. */
  readonly upperInclusive: boolean | null;
  /** True only when adjacent snapshot versions are known to share a contiguous endpoint. */
  readonly contiguousBoundaries: boolean | null;
  readonly source: DbtSnapshotIntervalSource;
}

export interface DbtSnapshotIntervalConsumer {
  readonly consumerId: string;
  readonly snapshotId: string;
  readonly enabled: boolean;
  readonly validFromColumn: string | null;
  readonly validToColumn: string | null;
  /** Declared inclusion of the consumer's lower join bound; null if unknown. */
  readonly lowerInclusive: boolean | null;
  /** Declared inclusion of the consumer's upper join bound; null if unknown. */
  readonly upperInclusive: boolean | null;
  readonly source: DbtSnapshotIntervalSource;
}

export interface DbtSnapshotIntervalRevision {
  readonly snapshots: readonly DbtSnapshotIntervalSnapshot[];
  readonly consumers: readonly DbtSnapshotIntervalConsumer[];
}

export interface DbtSnapshotIntervalOverlapInput {
  readonly before: DbtSnapshotIntervalRevision;
  readonly after: DbtSnapshotIntervalRevision;
}

export type DbtSnapshotIntervalOverlapStatus =
  | 'overlap-introduced'
  | 'existing-overlap'
  | 'overlap-resolved'
  | 'gap-introduced'
  | 'existing-gap'
  | 'gap-resolved'
  | 'unchanged'
  | 'disabled'
  | 'inconclusive';

export type DbtSnapshotIntervalMatchCount = 0 | 1 | 2;

export interface DbtSnapshotIntervalOverlapAssessment {
  readonly consumerId: string;
  readonly beforeSnapshotId: string;
  readonly afterSnapshotId: string;
  readonly status: DbtSnapshotIntervalOverlapStatus;
  readonly beforeMatchCount: DbtSnapshotIntervalMatchCount | null;
  readonly afterMatchCount: DbtSnapshotIntervalMatchCount | null;
  readonly beforeSource: DbtSnapshotIntervalSource;
  readonly afterSource: DbtSnapshotIntervalSource;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotIntervalOverlapReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_INTERVAL_OVERLAP_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly conditionalOnSuppliedModel: true;
  readonly assessments: readonly DbtSnapshotIntervalOverlapAssessment[];
}

interface NormalizedRevision {
  readonly snapshots: Map<string, DbtSnapshotIntervalSnapshot>;
  readonly consumers: Map<string, DbtSnapshotIntervalConsumer>;
}

const fail = (): never => {
  throw new Error('invalid dbt snapshot interval-overlap input');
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
const validColumn = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && COLUMN_PATTERN.test(value));
const validNullableBool = (value: unknown): value is boolean | null =>
  value === null || typeof value === 'boolean';
const validSource = (value: unknown): value is DbtSnapshotIntervalSource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  !value.file.split('/').some((part) => !part || part === '.' || part === '..') &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeRevision(value: unknown): NormalizedRevision {
  if (
    !record(value) ||
    !dense(value.snapshots) ||
    !dense(value.consumers) ||
    value.snapshots.length > ITEM_LIMIT ||
    value.consumers.length > ITEM_LIMIT
  )
    fail();

  const revision = value as Record<string, unknown>;
  const snapshots = new Map<string, DbtSnapshotIntervalSnapshot>();
  for (const item of revision.snapshots as readonly unknown[]) {
    if (
      !record(item) ||
      !validId(item.uniqueId) ||
      typeof item.enabled !== 'boolean' ||
      !validColumn(item.validFromColumn) ||
      !validColumn(item.validToColumn) ||
      !validNullableBool(item.lowerInclusive) ||
      !validNullableBool(item.upperInclusive) ||
      !validNullableBool(item.contiguousBoundaries) ||
      !validSource(item.source) ||
      snapshots.has(item.uniqueId)
    )
      fail();
    const candidate = item as unknown as DbtSnapshotIntervalSnapshot;
    snapshots.set(candidate.uniqueId, {
      uniqueId: candidate.uniqueId,
      enabled: candidate.enabled,
      validFromColumn: candidate.validFromColumn,
      validToColumn: candidate.validToColumn,
      lowerInclusive: candidate.lowerInclusive,
      upperInclusive: candidate.upperInclusive,
      contiguousBoundaries: candidate.contiguousBoundaries,
      source: { file: candidate.source.file, line: candidate.source.line },
    });
  }

  const consumers = new Map<string, DbtSnapshotIntervalConsumer>();
  for (const item of revision.consumers as readonly unknown[]) {
    if (
      !record(item) ||
      !validId(item.consumerId) ||
      !validId(item.snapshotId) ||
      typeof item.enabled !== 'boolean' ||
      !validColumn(item.validFromColumn) ||
      !validColumn(item.validToColumn) ||
      !validNullableBool(item.lowerInclusive) ||
      !validNullableBool(item.upperInclusive) ||
      !validSource(item.source) ||
      consumers.has(item.consumerId)
    )
      fail();
    const candidate = item as unknown as DbtSnapshotIntervalConsumer;
    consumers.set(candidate.consumerId, {
      consumerId: candidate.consumerId,
      snapshotId: candidate.snapshotId,
      enabled: candidate.enabled,
      validFromColumn: candidate.validFromColumn,
      validToColumn: candidate.validToColumn,
      lowerInclusive: candidate.lowerInclusive,
      upperInclusive: candidate.upperInclusive,
      source: { file: candidate.source.file, line: candidate.source.line },
    });
  }

  return { snapshots, consumers };
}

function evaluateEndpointMatchCount(
  consumer: DbtSnapshotIntervalConsumer,
  snapshot: DbtSnapshotIntervalSnapshot | undefined,
): DbtSnapshotIntervalMatchCount | null {
  if (!snapshot) return null;
  if (snapshot.contiguousBoundaries !== true) return null;
  if (
    snapshot.validFromColumn === null ||
    snapshot.validToColumn === null ||
    consumer.validFromColumn === null ||
    consumer.validToColumn === null
  )
    return null;
  if (
    consumer.validFromColumn !== snapshot.validFromColumn ||
    consumer.validToColumn !== snapshot.validToColumn
  )
    return null;
  if (
    snapshot.lowerInclusive === null ||
    snapshot.upperInclusive === null ||
    consumer.lowerInclusive === null ||
    consumer.upperInclusive === null
  )
    return null;

  const matchesEarlier = snapshot.upperInclusive && consumer.upperInclusive;
  const matchesLater = snapshot.lowerInclusive && consumer.lowerInclusive;
  return ((matchesEarlier ? 1 : 0) + (matchesLater ? 1 : 0)) as DbtSnapshotIntervalMatchCount;
}

function classifyTransition(
  beforeCount: DbtSnapshotIntervalMatchCount | null,
  afterCount: DbtSnapshotIntervalMatchCount | null,
): DbtSnapshotIntervalOverlapStatus {
  if (beforeCount === null || afterCount === null) return 'inconclusive';
  if (afterCount === 2) return beforeCount === 2 ? 'existing-overlap' : 'overlap-introduced';
  if (afterCount === 0) return beforeCount === 0 ? 'existing-gap' : 'gap-introduced';
  if (beforeCount === 2) return 'overlap-resolved';
  if (beforeCount === 0) return 'gap-resolved';
  return 'unchanged';
}

/**
 * Compares declared snapshot and consumer validity bounds across two revisions.
 * Results are conditional on the supplied interval model; no SQL is parsed and no warehouse rows are inspected.
 */
export function reviewDbtSnapshotIntervalOverlap(
  input: DbtSnapshotIntervalOverlapInput,
): DbtSnapshotIntervalOverlapReport {
  if (!record(input)) fail();
  const before = normalizeRevision(input.before);
  const after = normalizeRevision(input.after);
  const consumerIds = [...before.consumers.keys()]
    .filter((id) => after.consumers.has(id))
    .sort(compareText);

  const assessments: DbtSnapshotIntervalOverlapAssessment[] = consumerIds.map((consumerId) => {
    const priorConsumer = before.consumers.get(consumerId)!;
    const currentConsumer = after.consumers.get(consumerId)!;
    const priorSnapshot = before.snapshots.get(priorConsumer.snapshotId);
    const currentSnapshot = after.snapshots.get(currentConsumer.snapshotId);

    const disabled =
      !priorConsumer.enabled ||
      !currentConsumer.enabled ||
      priorSnapshot?.enabled === false ||
      currentSnapshot?.enabled === false;

    const beforeMatchCount = disabled
      ? null
      : evaluateEndpointMatchCount(priorConsumer, priorSnapshot);
    const afterMatchCount = disabled
      ? null
      : evaluateEndpointMatchCount(currentConsumer, currentSnapshot);

    const status: DbtSnapshotIntervalOverlapStatus = disabled
      ? 'disabled'
      : classifyTransition(beforeMatchCount, afterMatchCount);

    return {
      consumerId,
      beforeSnapshotId: priorConsumer.snapshotId,
      afterSnapshotId: currentConsumer.snapshotId,
      status,
      beforeMatchCount,
      afterMatchCount,
      beforeSource: { ...priorConsumer.source },
      afterSource: { ...currentConsumer.source },
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    validatorVersion: DBT_SNAPSHOT_INTERVAL_OVERLAP_VERSION,
    evidenceLevel: 'model_inferred',
    conditionalOnSuppliedModel: true,
    assessments,
  };
}
