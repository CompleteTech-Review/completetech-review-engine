/**
 * Offline RecoveryGuard tracking of shrinking pgBackRest retention headroom.
 * Reports changes in spare declared coverage above matching objectives without
 * claiming backup execution, restore success, or RPO/RTO compliance.
 */
export const BACKUP_RETENTION_HEADROOM_VERSION = '1.0.0';

import {
  reviewBackupRetention,
  type BackupRetentionReviewInput,
  type RecoveryRetentionRequirement,
  type RetentionAssessment,
  type RetentionKind,
  type RetentionTimeUnit,
} from './backup-retention-review.js';

export interface BackupRetentionHeadroomInput {
  readonly before: BackupRetentionReviewInput;
  readonly after: BackupRetentionReviewInput;
}

export type RetentionHeadroomStatus =
  'shrinking' | 'expanded' | 'unchanged' | 'shortfall' | 'recovered' | 'unknown';

export interface RetentionHeadroomEntry {
  readonly stanza: string;
  readonly repository: string;
  readonly kind: RetentionKind;
  readonly status: RetentionHeadroomStatus;
  readonly requiredQuantity: number;
  readonly unit?: 'hour';
  readonly beforeHeadroom?: number;
  readonly afterHeadroom?: number;
  readonly headroomDelta?: number;
  readonly before: RetentionAssessment;
  readonly after: RetentionAssessment;
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupRetentionHeadroomReport {
  readonly checkerVersion: typeof BACKUP_RETENTION_HEADROOM_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly shrinkingHeadroom: readonly RetentionHeadroomEntry[];
  readonly entries: readonly RetentionHeadroomEntry[];
  readonly limitations: readonly string[];
}

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const LIMITATIONS = Object.freeze([
  'Declared pgBackRest retention headroom describes supplied configuration only and does not demonstrate backup success, restore success, or RPO/RTO compliance.',
  'Shrinking headroom reports loss of spare coverage while the declared objective remains satisfied; actual shortfalls are handled by compareBackupRetention.',
  'Requirements are caller supplied and must match after exact unit normalization; no objectives or product defaults are inferred.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function scopeKey(item: { stanza: string; repository: string; kind: RetentionKind }): string {
  return JSON.stringify([item.stanza, item.repository, item.kind]);
}

function unitScale(unit: RetentionTimeUnit | undefined, kind: RetentionKind): bigint {
  if (kind === 'full-count') {
    if (unit !== undefined) fail();
    return 1n;
  }
  if (unit === 'hour') return 1n;
  if (unit === 'day') return 24n;
  if (unit === 'week') return 168n;
  fail();
}

function normalizedRequirementMap(
  requirements: readonly RecoveryRetentionRequirement[],
): Map<string, { readonly required: bigint; readonly kind: RetentionKind }> {
  const map = new Map<string, { readonly required: bigint; readonly kind: RetentionKind }>();
  for (const item of requirements) {
    const scaled = BigInt(item.quantity) * unitScale(item.unit, item.kind);
    if (scaled < 1n || scaled > MAX_SAFE_BIGINT) fail();
    const key = scopeKey(item);
    map.set(key, { required: scaled, kind: item.kind });
  }
  return map;
}

/**
 * Compare remaining declared retention headroom across two revisions against the
 * same normalized explicit requirements. Distinguishes shrinking spare coverage
 * while still sufficient from shortfalls handled by compareBackupRetention.
 */
export function measureBackupRetentionHeadroom(
  input: BackupRetentionHeadroomInput,
): BackupRetentionHeadroomReport {
  if (!input || typeof input !== 'object' || !input.before || !input.after) fail();

  const before = reviewBackupRetention(input.before);
  const after = reviewBackupRetention(input.after);

  const beforeRequirements = normalizedRequirementMap(input.before.requirements);
  const afterRequirements = normalizedRequirementMap(input.after.requirements);
  if (beforeRequirements.size !== afterRequirements.size) fail();
  for (const [key, beforeReq] of beforeRequirements) {
    const afterReq = afterRequirements.get(key);
    if (!afterReq || beforeReq.required !== afterReq.required) fail();
  }

  const beforeByScope = new Map(
    before.assessments.map((assessment) => [scopeKey(assessment), assessment]),
  );
  const afterByScope = new Map(
    after.assessments.map((assessment) => [scopeKey(assessment), assessment]),
  );

  const sortedKeys = [...beforeRequirements.keys()].sort(compareText);
  const entries: RetentionHeadroomEntry[] = [];
  const shrinkingHeadroom: RetentionHeadroomEntry[] = [];

  for (const key of sortedKeys) {
    const requirement = beforeRequirements.get(key)!;
    const previous = beforeByScope.get(key);
    const current = afterByScope.get(key);
    if (!previous || !current) fail();

    const required = requirement.required;
    const beforeHeadroom =
      previous.status === 'sufficient' && previous.declaredQuantity !== undefined
        ? BigInt(previous.declaredQuantity) - required
        : undefined;
    const afterHeadroom =
      current.status === 'sufficient' && current.declaredQuantity !== undefined
        ? BigInt(current.declaredQuantity) - required
        : undefined;

    if (
      (beforeHeadroom !== undefined && beforeHeadroom < 0n) ||
      (afterHeadroom !== undefined && afterHeadroom < 0n)
    ) {
      fail();
    }

    let status: RetentionHeadroomStatus;
    let headroomDelta: bigint | undefined;

    if (current.status === 'shortfall') {
      status = 'shortfall';
    } else if (previous.status === 'shortfall' && current.status === 'sufficient') {
      status = 'recovered';
    } else if (previous.status === 'unknown' || current.status === 'unknown') {
      status = 'unknown';
    } else if (beforeHeadroom !== undefined && afterHeadroom !== undefined) {
      headroomDelta = afterHeadroom - beforeHeadroom;
      status = headroomDelta < 0n ? 'shrinking' : headroomDelta > 0n ? 'expanded' : 'unchanged';
    } else {
      status = 'unknown';
    }

    const entry: RetentionHeadroomEntry = {
      stanza: current.stanza,
      repository: current.repository,
      kind: current.kind,
      status,
      requiredQuantity: Number(required),
      ...(current.kind === 'time' ? { unit: 'hour' as const } : {}),
      ...(beforeHeadroom === undefined ? {} : { beforeHeadroom: Number(beforeHeadroom) }),
      ...(afterHeadroom === undefined ? {} : { afterHeadroom: Number(afterHeadroom) }),
      ...(headroomDelta === undefined ? {} : { headroomDelta: Number(headroomDelta) }),
      before: previous,
      after: current,
      evidenceLevel: 'model_inferred',
    };

    entries.push(entry);
    if (status === 'shrinking') shrinkingHeadroom.push(entry);
  }

  return {
    checkerVersion: BACKUP_RETENTION_HEADROOM_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    shrinkingHeadroom,
    entries,
    limitations: [...LIMITATIONS],
  };
}
