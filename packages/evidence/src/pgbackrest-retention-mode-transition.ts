/** Offline model of pgBackRest full-backup coverage across a retention-mode change. */
export const PGBACKREST_RETENTION_MODE_TRANSITION_VERSION = '1.0.0';

import type { RetentionSource, RetentionTimeUnit } from './backup-retention-review.js';

const ITEM_LIMIT = 1000;
const EVIDENCE_LEVEL = 'model_inferred' as const;

export interface FullRetentionPolicy {
  readonly stanza: string;
  readonly repository: string;
  readonly kind: 'full-count' | 'time';
  /** Positive decimal integer, following backup-retention-review quantity rules. */
  readonly quantity: string;
  readonly unit?: RetentionTimeUnit;
  readonly source: RetentionSource;
}

export interface PgBackRestRetentionSnapshot {
  readonly policies: readonly FullRetentionPolicy[];
  /** Backup timestamps are independently scoped to a stanza and repository. */
  readonly backupHistories: readonly FullBackupHistory[];
  /** Explicit instant used for both revisions. */
  readonly evaluatedAt: string;
}

export interface FullBackupHistory {
  readonly stanza: string;
  readonly repository: string;
  /** Explicit ISO-8601 timestamps with a UTC designator or numeric offset. */
  readonly fullBackupTimestamps: readonly string[];
}

export interface PgBackRestRetentionModeTransitionInput {
  readonly before: PgBackRestRetentionSnapshot;
  readonly after: PgBackRestRetentionSnapshot;
  /** Required age of the oldest retained full backup, in hours. */
  readonly requiredHorizonHours: number;
}

export type RetentionCoverageStatus = 'covered' | 'shortfall' | 'unknown';

export interface RetentionModeAssessment {
  readonly stanza: string;
  readonly repository: string;
  readonly kind: 'full-count' | 'time';
  readonly status: RetentionCoverageStatus;
  readonly configuredQuantity?: number;
  readonly unit?: RetentionTimeUnit;
  readonly requiredHorizonHours: number;
  readonly evaluatedAt: string;
  readonly suppliedBackupCount: number;
  readonly retainedBackupTimestamps: readonly string[];
  readonly oldestRetainedBackup?: string;
  readonly sources: readonly RetentionSource[];
  readonly uncertaintyReasons: readonly (
    | 'missing-policy'
    | 'ambiguous-policy'
    | 'uncertain-quantity'
    | 'uncertain-unit'
    | 'invalid-backup-timestamp'
    | 'incomplete-history'
  )[];
  readonly evidenceLevel: typeof EVIDENCE_LEVEL;
}

export interface RetentionModeTransition {
  readonly before: RetentionModeAssessment;
  readonly after: RetentionModeAssessment;
  readonly coverageChanged: boolean;
  readonly evidenceLevel: typeof EVIDENCE_LEVEL;
}

export interface PgBackRestRetentionModeTransitionReport {
  readonly checkerVersion: typeof PGBACKREST_RETENTION_MODE_TRANSITION_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: typeof EVIDENCE_LEVEL;
  readonly transitions: readonly RetentionModeTransition[];
  readonly limitations: readonly string[];
}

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

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validUnit(value: unknown): value is RetentionTimeUnit {
  return value === 'hour' || value === 'day' || value === 'week';
}

function instant(value: unknown): number | undefined {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function scale(unit: RetentionTimeUnit): number {
  return unit === 'hour' ? 1 : unit === 'day' ? 24 : 168;
}

function scope(stanza: string, repository: string): string {
  return JSON.stringify([stanza, repository]);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface NormalizedHistory {
  readonly backups: readonly { text: string; ms: number }[];
  readonly badBackupTimestamp: boolean;
}

interface NormalizedSnapshot {
  evaluatedAt: string;
  evaluatedAtMs: number;
  histories: Map<string, NormalizedHistory>;
  policies: Map<string, FullRetentionPolicy[]>;
}

function normalize(snapshot: unknown): NormalizedSnapshot {
  if (!record(snapshot) || !dense(snapshot.policies) || !dense(snapshot.backupHistories)) fail();
  if (snapshot.policies.length > ITEM_LIMIT || snapshot.backupHistories.length > ITEM_LIMIT) fail();
  const evaluatedAtMs = instant(snapshot.evaluatedAt);
  if (evaluatedAtMs === undefined) fail();
  const policies = new Map<string, FullRetentionPolicy[]>();
  for (const policy of snapshot.policies) {
    if (!record(policy) || !validId(policy.stanza) || !validId(policy.repository)) fail();
    if (policy.kind !== 'full-count' && policy.kind !== 'time') fail();
    if (
      !record(policy.source) ||
      typeof policy.source.file !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,256}$/.test(policy.source.file) ||
      !Number.isSafeInteger(policy.source.line) ||
      (policy.source.line as number) < 1
    )
      fail();
    const key = scope(policy.stanza, policy.repository);
    const group = policies.get(key) ?? [];
    group.push(policy as unknown as FullRetentionPolicy);
    policies.set(key, group);
  }
  const histories = new Map<string, NormalizedHistory>();
  for (const history of snapshot.backupHistories) {
    if (
      !record(history) ||
      !validId(history.stanza) ||
      !validId(history.repository) ||
      !dense(history.fullBackupTimestamps) ||
      history.fullBackupTimestamps.length > ITEM_LIMIT
    )
      fail();
    const key = scope(history.stanza, history.repository);
    if (histories.has(key)) fail();
    const backups: { text: string; ms: number }[] = [];
    let badBackupTimestamp = false;
    for (const value of history.fullBackupTimestamps) {
      const ms = instant(value);
      if (ms === undefined) badBackupTimestamp = true;
      else if (ms <= evaluatedAtMs) backups.push({ text: value as string, ms });
    }
    backups.sort((a, b) => a.ms - b.ms || compareText(a.text, b.text));
    histories.set(key, { backups, badBackupTimestamp });
  }
  return { evaluatedAt: snapshot.evaluatedAt as string, evaluatedAtMs, histories, policies };
}

function assess(
  stanza: string,
  repository: string,
  policies: readonly FullRetentionPolicy[],
  history: NormalizedHistory | undefined,
  snapshot: NormalizedSnapshot,
  horizonHours: number,
): RetentionModeAssessment {
  const reasons = new Set<RetentionModeAssessment['uncertaintyReasons'][number]>();
  if (!policies.length) reasons.add('missing-policy');
  if (policies.length > 1) reasons.add('ambiguous-policy');
  if (!history) reasons.add('incomplete-history');
  if (history?.badBackupTimestamp) reasons.add('invalid-backup-timestamp');
  const backups = history?.backups ?? [];
  const policy = policies.length === 1 ? policies[0] : undefined;
  const quantity =
    policy && typeof policy.quantity === 'string' && /^[1-9][0-9]{0,8}$/.test(policy.quantity)
      ? Number(policy.quantity)
      : undefined;
  if (policy && quantity === undefined) reasons.add('uncertain-quantity');
  const unitValid =
    policy && (policy.kind === 'full-count' ? policy.unit === undefined : validUnit(policy.unit));
  if (policy && !unitValid) reasons.add('uncertain-unit');
  let kept: NormalizedHistory['backups'] = [];
  if (policy && quantity !== undefined && unitValid) {
    if (policy.kind === 'full-count') {
      kept = backups.slice(-quantity);
    } else {
      const cutoff =
        snapshot.evaluatedAtMs - quantity * scale(policy.unit as RetentionTimeUnit) * 3_600_000;
      const within = backups.filter((backup) => backup.ms >= cutoff);
      const boundary = backups.filter((backup) => backup.ms < cutoff).at(-1);
      kept = boundary ? [boundary, ...within] : within;
    }
    if (!backups.length || backups[0]!.ms > snapshot.evaluatedAtMs - horizonHours * 3_600_000)
      reasons.add('incomplete-history');
  }
  const oldest = kept[0];
  const status: RetentionCoverageStatus = reasons.size
    ? 'unknown'
    : oldest && oldest.ms <= snapshot.evaluatedAtMs - horizonHours * 3_600_000
      ? 'covered'
      : 'shortfall';
  return {
    stanza,
    repository,
    kind: policy?.kind ?? policies[0]?.kind ?? 'full-count',
    status,
    ...(quantity === undefined ? {} : { configuredQuantity: quantity }),
    ...(policy?.kind === 'time' && validUnit(policy.unit) ? { unit: policy.unit } : {}),
    requiredHorizonHours: horizonHours,
    evaluatedAt: snapshot.evaluatedAt,
    suppliedBackupCount: backups.length,
    retainedBackupTimestamps: kept.map((backup) => backup.text),
    ...(oldest ? { oldestRetainedBackup: oldest.text } : {}),
    sources: policies
      .map(({ source }) => source)
      .sort((a, b) => compareText(a.file, b.file) || a.line - b.line),
    uncertaintyReasons: [...reasons].sort(compareText),
    evidenceLevel: EVIDENCE_LEVEL,
  };
}

/** Compare retention-mode coverage using only the explicit timestamps and horizon supplied by the caller. */
export function comparePgBackRestRetentionModeTransition(
  input: PgBackRestRetentionModeTransitionInput,
): PgBackRestRetentionModeTransitionReport {
  if (
    !record(input) ||
    !Number.isSafeInteger(input.requiredHorizonHours) ||
    input.requiredHorizonHours < 1
  )
    fail();
  const before = normalize(input.before);
  const after = normalize(input.after);
  if (before.evaluatedAtMs !== after.evaluatedAtMs) fail();
  const keys = [...new Set([...before.policies.keys(), ...after.policies.keys()])].sort(
    compareText,
  );
  const transitions = keys.map((key) => {
    const [stanza, repository] = JSON.parse(key) as [string, string];
    const prior = assess(
      stanza,
      repository,
      before.policies.get(key) ?? [],
      before.histories.get(key),
      before,
      input.requiredHorizonHours,
    );
    const current = assess(
      stanza,
      repository,
      after.policies.get(key) ?? [],
      after.histories.get(key),
      after,
      input.requiredHorizonHours,
    );
    return {
      before: prior,
      after: current,
      coverageChanged: prior.status !== current.status,
      evidenceLevel: EVIDENCE_LEVEL,
    };
  });
  return {
    checkerVersion: PGBACKREST_RETENTION_MODE_TRANSITION_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: EVIDENCE_LEVEL,
    transitions,
    limitations: [
      'Coverage is a hypothetical selection from caller-supplied full backup timestamps and does not establish backup existence, success, expiration behavior, or recoverability.',
      'No schedule, missing timestamps, product defaults, or retention objective is inferred; the evaluation instant and restore-point horizon are caller supplied.',
      'Time policy keeps the newest full backup at or before its cutoff as the boundary backup.',
      'All output is capped at model_inferred evidence.',
    ],
  };
}
