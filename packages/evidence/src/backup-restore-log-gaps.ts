/** Offline reachability assessment for normalized backup and transaction-log evidence. */
export const BACKUP_RESTORE_LOG_GAPS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const TIMELINE_LIMIT = 100;
const POSITION = /^(0|[1-9][0-9]{0,127})$/;

export interface BackupRestoreBase {
  readonly id: string;
  readonly completionPosition: string;
}

export interface BackupRestoreTarget {
  readonly id: string;
  readonly position: string;
}

/** Available transaction log coverage is represented as a half-open [start, end) interval. */
export interface BackupRestoreLogInterval {
  readonly id: string;
  readonly start: string;
  readonly end: string;
}

export interface BackupRestoreTimelineInput {
  readonly id: string;
  readonly inventoryComplete: boolean;
  readonly bases: readonly BackupRestoreBase[];
  readonly targets: readonly BackupRestoreTarget[];
  readonly logs: readonly BackupRestoreLogInterval[];
}

export interface BackupRestoreLogGapsInput {
  readonly timelines: readonly BackupRestoreTimelineInput[];
}

export type BackupRestoreStatus = 'reachable' | 'unreachable' | 'unknown';

export interface BackupRestoreBaseAssessment {
  readonly baseId: string;
  readonly status: BackupRestoreStatus;
  readonly firstUncoveredSpan?: { readonly start: string; readonly end: string };
}

export interface BackupRestoreTargetAssessment {
  readonly timelineId: string;
  readonly targetId: string;
  readonly targetPosition: string;
  readonly status: BackupRestoreStatus;
  readonly eligibleBaseIds: readonly string[];
  readonly assessments: readonly BackupRestoreBaseAssessment[];
  readonly firstUncoveredSpan?: { readonly start: string; readonly end: string };
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupRestoreLogGapsReport {
  readonly checkerVersion: typeof BACKUP_RESTORE_LOG_GAPS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly BackupRestoreTargetAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized observations; this check does not verify their provenance or availability.',
  'Reachability describes supplied position coverage only and does not establish recoverability or a successful restore drill.',
  'Incomplete inventories remain unknown, and timelines are never joined.',
  'All outputs are model_inferred evidence only; no recovery or external access is performed.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function position(value: unknown): value is string {
  return typeof value === 'string' && POSITION.test(value);
}

function uniqueIds(items: readonly { readonly id: string }[]): boolean {
  return new Set(items.map((item) => item.id)).size === items.length;
}

function mergeIntervals(logs: readonly BackupRestoreLogInterval[]): Array<[bigint, bigint]> {
  const sorted = logs
    .map((log) => [BigInt(log.start), BigInt(log.end)] as [bigint, bigint])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1));
  const merged: Array<[bigint, bigint]> = [];
  for (const [start, end] of sorted) {
    const previous = merged.at(-1);
    if (!previous || start > previous[1]) merged.push([start, end]);
    else if (end > previous[1]) previous[1] = end;
  }
  return merged;
}

function firstGap(
  start: bigint,
  end: bigint,
  merged: readonly (readonly [bigint, bigint])[],
): { start: string; end: string } | undefined {
  if (start === end) return undefined;
  let cursor = start;
  for (const [rangeStart, rangeEnd] of merged) {
    if (rangeEnd <= cursor) continue;
    if (rangeStart > cursor)
      return { start: cursor.toString(), end: (rangeStart < end ? rangeStart : end).toString() };
    if (rangeEnd > cursor) cursor = rangeEnd;
    if (cursor >= end) return undefined;
  }
  return cursor < end ? { start: cursor.toString(), end: end.toString() } : undefined;
}

/** Assess each explicitly requested target against retained bases and available log ranges. */
export function reviewBackupRestoreLogGaps(
  input: BackupRestoreLogGapsInput,
): BackupRestoreLogGapsReport {
  if (!isRecord(input) || !dense(input.timelines) || input.timelines.length > TIMELINE_LIMIT)
    fail();
  let count = 0;
  const timelineIds = new Set<string>();
  const assessments: BackupRestoreTargetAssessment[] = [];
  for (const timeline of input.timelines) {
    if (
      !isRecord(timeline) ||
      !isId(timeline.id) ||
      timelineIds.has(timeline.id) ||
      typeof timeline.inventoryComplete !== 'boolean' ||
      !dense(timeline.bases) ||
      !dense(timeline.targets) ||
      !dense(timeline.logs)
    )
      fail();
    timelineIds.add(timeline.id);
    count += timeline.bases.length + timeline.targets.length + timeline.logs.length;
    if (count > ITEM_LIMIT) fail();
    for (const item of timeline.bases) {
      if (!isRecord(item) || !isId(item.id) || !position(item.completionPosition)) fail();
    }
    for (const item of timeline.targets) {
      if (!isRecord(item) || !isId(item.id) || !position(item.position)) fail();
    }
    for (const item of timeline.logs) {
      if (!isRecord(item) || !isId(item.id) || !position(item.start) || !position(item.end)) fail();
      if (BigInt(item.start) >= BigInt(item.end)) fail();
    }
    if (!uniqueIds(timeline.bases) || !uniqueIds(timeline.targets) || !uniqueIds(timeline.logs))
      fail();

    const merged = mergeIntervals(timeline.logs);
    for (const target of timeline.targets) {
      const targetPosition = BigInt(target.position);
      const eligible = timeline.bases
        .filter((base) => BigInt(base.completionPosition) <= targetPosition)
        .sort((a, b) =>
          BigInt(a.completionPosition) < BigInt(b.completionPosition)
            ? -1
            : BigInt(a.completionPosition) > BigInt(b.completionPosition)
              ? 1
              : a.id.localeCompare(b.id),
        );
      const perBase = eligible.map((base): BackupRestoreBaseAssessment => {
        const gap = firstGap(BigInt(base.completionPosition), targetPosition, merged);
        return {
          baseId: base.id,
          status: !timeline.inventoryComplete ? 'unknown' : gap ? 'unreachable' : 'reachable',
          ...(gap ? { firstUncoveredSpan: gap } : {}),
        };
      });
      const reachable = perBase.find((item) => item.status === 'reachable');
      const selected = reachable ?? perBase.find((item) => item.firstUncoveredSpan);
      assessments.push({
        timelineId: timeline.id,
        targetId: target.id,
        targetPosition: target.position,
        status:
          !timeline.inventoryComplete || eligible.length === 0
            ? 'unknown'
            : reachable
              ? 'reachable'
              : 'unreachable',
        eligibleBaseIds: eligible.map((base) => base.id),
        assessments: perBase,
        ...(selected?.firstUncoveredSpan
          ? { firstUncoveredSpan: selected.firstUncoveredSpan }
          : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  assessments.sort(
    (a, b) => a.timelineId.localeCompare(b.timelineId) || a.targetId.localeCompare(b.targetId),
  );
  return {
    checkerVersion: BACKUP_RESTORE_LOG_GAPS_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    limitations: [...LIMITATIONS],
  };
}
