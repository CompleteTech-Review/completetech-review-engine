import type { ResticDurationUnit, ResticRetentionDuration } from './restic-retention-duration.js';

export const RESTIC_RETENTION_ANCHOR_SHIFT_VERSION = '1.0.0';

const GROUP_LIMIT = 1_000;
const REQUIREMENT_LIMIT = 1_000;
const SNAPSHOT_LIMIT = 10_000;

interface Scope {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
}

interface RequiredPoint extends Scope {
  readonly snapshotId: string;
}

interface Group extends Scope {
  readonly membershipResolved: boolean;
  readonly snapshots: readonly { readonly snapshotId: string; readonly time: string }[];
}

interface Inventory {
  readonly inventoryComplete: boolean;
  readonly groups: readonly Group[];
}

export interface ResticRetentionAnchorShiftInput {
  readonly keepWithin: ResticRetentionDuration;
  readonly requirements: readonly RequiredPoint[];
  readonly before: Inventory;
  readonly after: Inventory;
}

type Side = 'before' | 'after';
type Uncertainty =
  | 'duration-overflow'
  | 'unsupported-calendar-unit'
  | `${Side}-${'incomplete-inventory' | 'missing-group' | 'unresolved-membership'}`;

interface Observation {
  readonly newestTime: string | null;
  readonly snapshotTime: string | null;
  readonly coverage: 'inside' | 'outside' | 'absent' | 'unknown';
}

export interface ResticRetentionAnchorShiftAssessment extends RequiredPoint {
  readonly before: Observation;
  readonly after: Observation;
  readonly status:
    'lost-window-coverage' | 'gained-window-coverage' | 'unchanged' | 'absent' | 'unknown';
  readonly uncertaintyReasons: readonly Uncertainty[];
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticRetentionAnchorShiftReport {
  readonly checkerVersion: typeof RESTIC_RETENTION_ANCHOR_SHIFT_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly keepWithinSeconds: string | null;
  readonly assessments: readonly ResticRetentionAnchorShiftAssessment[];
  readonly findings: readonly ResticRetentionAnchorShiftAssessment[];
  readonly limitations: readonly string[];
}

const FACTORS: Record<ResticDurationUnit, number | null> = {
  second: 1,
  minute: 60,
  hour: 3600,
  day: 86400,
  week: 604800,
  month: null,
  year: null,
};

function fail(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bounded(items: readonly unknown[], limit: number): void {
  if (!Array.isArray(items) || items.length > limit) fail();
  for (let i = 0; i < items.length; i++) if (!Object.hasOwn(items, i)) fail();
}

function identifier(value: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/.test(value)) fail();
  return value;
}

function scopeKey(scope: Scope): string {
  if (!record(scope)) fail();
  return [identifier(scope.repository), identifier(scope.hostId), identifier(scope.groupId)].join(
    '\0',
  );
}

function milliseconds(time: string): number {
  if (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(time))
    fail();
  const value = Date.parse(time);
  // Date.parse can roll impossible calendar dates and 24:00 into the next day.
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 19) !== time.slice(0, 19))
    fail();
  return value;
}

function windowSeconds(duration: ResticRetentionDuration): number | Uncertainty {
  if (
    !record(duration) ||
    !Number.isSafeInteger(duration.value) ||
    duration.value < 1 ||
    typeof duration.unit !== 'string' ||
    !Object.hasOwn(FACTORS, duration.unit)
  )
    fail();
  const factor = FACTORS[duration.unit];
  if (factor === null) return 'unsupported-calendar-unit';
  const seconds = duration.value * factor;
  return Number.isSafeInteger(seconds) ? seconds : 'duration-overflow';
}

interface IndexedGroup {
  readonly resolved: boolean;
  readonly newest: number | null;
  readonly times: Map<string, number>;
}

function indexGroups(
  inventory: Inventory,
  previous?: Map<string, IndexedGroup>,
): Map<string, IndexedGroup> {
  if (!record(inventory) || typeof inventory.inventoryComplete !== 'boolean') fail();
  bounded(inventory.groups, GROUP_LIMIT);
  const groups = new Map<string, IndexedGroup>();
  let remaining = SNAPSHOT_LIMIT;
  for (const group of inventory.groups) {
    const key = scopeKey(group);
    if (groups.has(key) || typeof group.membershipResolved !== 'boolean') fail();
    bounded(group.snapshots, remaining);
    remaining -= group.snapshots.length;
    const times = new Map<string, number>();
    const prior = previous?.get(key);
    let newest: number | null = null;
    for (const snapshot of group.snapshots) {
      if (!record(snapshot)) fail();
      const id = identifier(snapshot.snapshotId);
      const time = milliseconds(snapshot.time);
      const priorTime = prior?.times.get(id);
      // A changed timestamp for the same point could masquerade as an anchor shift.
      if (times.has(id) || (priorTime !== undefined && priorTime !== time)) fail();
      times.set(id, time);
      if (newest === null || time > newest) newest = time;
    }
    groups.set(key, { resolved: group.membershipResolved, newest, times });
  }
  return groups;
}

function observe(
  side: Side,
  complete: boolean,
  group: IndexedGroup | undefined,
  snapshotId: string,
  windowMs: bigint | null,
  reasons: Uncertainty[],
): Observation {
  if (!complete) reasons.push(`${side}-incomplete-inventory`);
  if (!group) reasons.push(`${side}-missing-group`);
  else if (!group.resolved) reasons.push(`${side}-unresolved-membership`);
  if (!complete || !group?.resolved)
    return { newestTime: null, snapshotTime: null, coverage: 'unknown' };

  const newestTime = group.newest === null ? null : new Date(group.newest).toISOString();
  const time = group.times.get(snapshotId);
  if (time === undefined || group.newest === null)
    return { newestTime, snapshotTime: null, coverage: 'absent' };
  // The lower bound is open. Both times are four-digit-year UTC instants.
  const age = BigInt(group.newest - time);
  return {
    newestTime,
    snapshotTime: new Date(time).toISOString(),
    coverage: windowMs === null ? 'unknown' : age < windowMs ? 'inside' : 'outside',
  };
}

function status(
  before: Observation,
  after: Observation,
  reasons: readonly Uncertainty[],
): ResticRetentionAnchorShiftAssessment['status'] {
  if (reasons.length > 0) return 'unknown';
  if (before.coverage === 'absent' || after.coverage === 'absent') return 'absent';
  if (before.coverage === after.coverage) return 'unchanged';
  return before.coverage === 'inside' ? 'lost-window-coverage' : 'gained-window-coverage';
}

/** Compare the same keep-within window at each group's two independently derived anchors. */
export function compareResticRetentionAnchorShift(
  input: ResticRetentionAnchorShiftInput,
): ResticRetentionAnchorShiftReport {
  if (!record(input)) fail();
  bounded(input.requirements, REQUIREMENT_LIMIT);
  const seconds = windowSeconds(input.keepWithin);
  const windowMs = typeof seconds === 'number' ? BigInt(seconds) * 1000n : null;
  const base = indexGroups(input.before);
  const head = indexGroups(input.after, base);
  const assessments = new Map<string, ResticRetentionAnchorShiftAssessment>();
  for (const requirement of input.requirements) {
    const key = scopeKey(requirement);
    const snapshotId = identifier(requirement.snapshotId);
    const pointKey = key + '\0' + snapshotId;
    if (assessments.has(pointKey)) fail();
    const reasons: Uncertainty[] = typeof seconds === 'number' ? [] : [seconds];
    const before = observe(
      'before',
      input.before.inventoryComplete,
      base.get(key),
      snapshotId,
      windowMs,
      reasons,
    );
    const after = observe(
      'after',
      input.after.inventoryComplete,
      head.get(key),
      snapshotId,
      windowMs,
      reasons,
    );
    assessments.set(pointKey, {
      repository: requirement.repository,
      hostId: requirement.hostId,
      groupId: requirement.groupId,
      snapshotId,
      before,
      after,
      status: status(before, after, reasons),
      uncertaintyReasons: reasons,
      evidenceLevel: 'model_inferred',
    });
  }
  const sorted = [...assessments.keys()].sort().map((key) => assessments.get(key)!);
  return {
    checkerVersion: RESTIC_RETENTION_ANCHOR_SHIFT_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    keepWithinSeconds: typeof seconds === 'number' ? String(seconds) : null,
    assessments: sorted,
    findings: sorted.filter((item) => item.status === 'lost-window-coverage'),
    limitations: [
      'Only keep-within coverage is compared. Other retention rules may preserve a point outside the window.',
      'Caller-supplied group membership and UTC times are unverified. Absence from an inventory does not establish deletion.',
      'No restic commands, backups or recovery drills were run.',
    ],
  };
}
