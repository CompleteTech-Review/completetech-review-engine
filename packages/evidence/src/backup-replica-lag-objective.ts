/** Offline RPO comparison from caller-normalized copy completion observations. */
export const BACKUP_REPLICA_LAG_OBJECTIVE_VERSION = '1.0.0';
const ITEM_LIMIT = 1000;
const COMPARISON_LIMIT = 10000;

export interface BackupReplicaSnapshot {
  readonly transferId: string;
  readonly scopeId: string;
  readonly destinationId: string;
  /** Explicit UTC instant at which this source snapshot was taken. */
  readonly snapshotAt: string;
  /** Destination completion instant, or null while transfer is pending. */
  readonly completedAt: string | null;
}
export interface BackupReplicaLagObjectiveInput {
  readonly inventoryComplete: boolean;
  readonly requiredScopeIds: readonly string[];
  readonly requiredDestinationIds: readonly string[];
  readonly evaluatedAt: string;
  readonly maxAgeMs: number;
  readonly observations: readonly BackupReplicaSnapshot[];
}
export type ReplicaStatus = 'healthy' | 'breach' | 'pending' | 'missing' | 'unknown';
export interface ReplicaAssessment {
  readonly scopeId: string;
  readonly destinationId: string;
  readonly status: ReplicaStatus;
  readonly freshestSnapshotAt?: string;
  readonly completedAt?: string;
  readonly ageMs?: number;
  readonly pendingTransferIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface BackupReplicaLagObjectiveReport {
  readonly checkerVersion: typeof BACKUP_REPLICA_LAG_OBJECTIVE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly evaluatedAt: string;
  readonly maxAgeMs: number;
  readonly assessments: readonly ReplicaAssessment[];
  readonly limitations: readonly string[];
}
const LIMITATIONS = Object.freeze([
  'Caller-supplied timestamps and inventory are not authenticated and do not prove snapshot integrity or restore success.',
  'No storage, backup service, or live system was accessed; all results are model_inferred.',
]);
function fail(): never {
  throw new Error('invalid normalized input');
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}
function id(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function instant(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    return false;
  const n = Date.parse(value);
  return (
    Number.isFinite(n) &&
    new Date(n).toISOString() ===
      (value.includes('.')
        ? value.replace(/(\.\d{1,3})Z$/, (_, f: string) => `.${f.padEnd(3, '0')}Z`)
        : value.replace('Z', '.000Z'))
  );
}
function time(value: string): number {
  return Date.parse(value);
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function pair(scopeId: string, destinationId: string): string {
  return JSON.stringify([scopeId, destinationId]);
}

/** Select the newest completed source snapshot visible at evaluatedAt per required pair. */
export function reviewBackupReplicaLagObjective(
  input: BackupReplicaLagObjectiveInput,
): BackupReplicaLagObjectiveReport {
  if (
    !record(input) ||
    typeof input.inventoryComplete !== 'boolean' ||
    !instant(input.evaluatedAt) ||
    !Number.isSafeInteger(input.maxAgeMs) ||
    input.maxAgeMs < 0
  )
    fail();
  if (
    !dense(input.requiredScopeIds) ||
    !dense(input.requiredDestinationIds) ||
    !dense(input.observations)
  )
    fail();
  if (
    input.requiredScopeIds.length > ITEM_LIMIT ||
    input.requiredDestinationIds.length > ITEM_LIMIT ||
    input.observations.length > ITEM_LIMIT ||
    input.requiredScopeIds.length * input.requiredDestinationIds.length > COMPARISON_LIMIT
  )
    fail();
  const uniqueIds = (items: readonly unknown[]) => {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (!id(item) || seen.has(item)) fail();
      seen.add(item);
      result.push(item);
    }
    return result.sort(cmp);
  };
  const scopes = uniqueIds(input.requiredScopeIds),
    destinations = uniqueIds(input.requiredDestinationIds);
  const at = time(input.evaluatedAt);
  const byPair = new Map<string, Map<string, BackupReplicaSnapshot>>();
  const transfers = new Map<string, string>();
  for (const value of input.observations) {
    if (
      !record(value) ||
      !id(value.transferId) ||
      !id(value.scopeId) ||
      !id(value.destinationId) ||
      !instant(value.snapshotAt) ||
      !(value.completedAt === null || instant(value.completedAt))
    )
      fail();
    if (value.completedAt !== null && time(value.completedAt) < time(value.snapshotAt)) fail();
    const fingerprint = JSON.stringify([
      value.scopeId,
      value.destinationId,
      value.snapshotAt,
      value.completedAt,
    ]);
    const prior = transfers.get(value.transferId);
    if (prior !== undefined && prior !== fingerprint) fail();
    if (prior !== undefined) continue;
    transfers.set(value.transferId, fingerprint);
    const key = pair(value.scopeId, value.destinationId);
    const bucket = byPair.get(key) ?? new Map<string, BackupReplicaSnapshot>();
    bucket.set(value.transferId, value as unknown as BackupReplicaSnapshot);
    byPair.set(key, bucket);
  }
  const assessments: ReplicaAssessment[] = [];
  for (const scopeId of scopes)
    for (const destinationId of destinations) {
      const items = [...(byPair.get(pair(scopeId, destinationId))?.values() ?? [])].filter(
        (item) => time(item.snapshotAt) <= at,
      );
      const completed = items
        .filter((item) => item.completedAt !== null && time(item.completedAt) <= at)
        .sort(
          (a, b) =>
            time(b.snapshotAt) - time(a.snapshotAt) ||
            time(b.completedAt!) - time(a.completedAt!) ||
            cmp(a.transferId, b.transferId),
        );
      const pendingTransferIds = items
        .filter((item) => item.completedAt === null || time(item.completedAt) > at)
        .map((item) => item.transferId)
        .sort(cmp);
      const freshest = completed[0];
      const ageMs = freshest ? at - time(freshest.snapshotAt) : undefined;
      const status: ReplicaStatus = freshest
        ? ageMs! <= input.maxAgeMs
          ? 'healthy'
          : 'breach'
        : pendingTransferIds.length
          ? 'pending'
          : input.inventoryComplete
            ? 'missing'
            : 'unknown';
      assessments.push({
        scopeId,
        destinationId,
        status,
        ...(freshest
          ? {
              freshestSnapshotAt: freshest.snapshotAt,
              completedAt: freshest.completedAt!,
              ageMs: at - time(freshest.snapshotAt),
            }
          : {}),
        pendingTransferIds,
        evidenceLevel: 'model_inferred',
      });
    }
  return {
    checkerVersion: BACKUP_REPLICA_LAG_OBJECTIVE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    evaluatedAt: input.evaluatedAt,
    maxAgeMs: input.maxAgeMs,
    assessments,
    limitations: [...LIMITATIONS],
  };
}
