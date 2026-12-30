/**
 * Offline comparison of caller-supplied restic keep decisions across policy revisions.
 * No restic command is invoked and no snapshot contents or repositories are accessed.
 */
export const RESTIC_RETENTION_BUCKETS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export interface ResticRetentionBucketSnapshot {
  readonly repository: string;
  readonly groupId: string;
  readonly snapshotId: string;
  /** UTC timestamp in ISO 8601 form. */
  readonly timestamp: string;
}

export interface ResticRetentionKeepDecision {
  readonly revision: 'base' | 'head';
  readonly repository: string;
  readonly snapshotId: string;
  readonly keep: boolean;
}

export interface ResticRetentionRecoveryWindow {
  readonly repository: string;
  readonly groupId: string;
  readonly windowId: string;
  readonly start: string;
  readonly end: string;
}

export interface ResticRetentionBucketsInput {
  readonly inventoryComplete: boolean;
  readonly snapshots: readonly ResticRetentionBucketSnapshot[];
  readonly decisions: readonly ResticRetentionKeepDecision[];
  readonly windows: readonly ResticRetentionRecoveryWindow[];
}

export interface ResticRetentionBucketComparison {
  readonly repository: string;
  readonly groupId: string;
  readonly windowId: string;
  readonly status: 'covered' | 'lost-last-retained-snapshot' | 'unknown';
  readonly baseSurvivingCount: number;
  readonly headSurvivingCount: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticRetentionBucketsReport {
  readonly checkerVersion: typeof RESTIC_RETENTION_BUCKETS_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly ResticRetentionBucketComparison[];
  readonly findings: readonly ResticRetentionBucketComparison[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Coverage is computed only from the caller-provided snapshot timestamps and keep decisions; retention counts are not used to derive decisions.',
  'A surviving snapshot count does not establish backup integrity, availability, or restorability.',
  'No restic command is invoked, no snapshot contents or repository are accessed, and pruning is never executed.',
  'All outputs are model_inferred observations of supplied data only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && Array.from({ length: value.length }, (_, i) => i in value).every(Boolean);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
}

function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(value.slice(0, 19)) ? parsed : undefined;
}

function snapshotKey(repository: string, snapshotId: string): string {
  return JSON.stringify([repository, snapshotId]);
}

function windowKey(repository: string, groupId: string, windowId: string): string {
  return JSON.stringify([repository, groupId, windowId]);
}

/** Compares explicit retained snapshot coverage for matching repository/group recovery windows. */
export function compareResticRetentionBuckets(input: ResticRetentionBucketsInput): ResticRetentionBucketsReport {
  if (!isRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (![input.snapshots, input.decisions, input.windows].every(isDenseArray)) fail();
  if (input.snapshots.length > ITEM_LIMIT || input.decisions.length > ITEM_LIMIT || input.windows.length > ITEM_LIMIT) fail();

  const snapshots = new Map<string, { repository: string; groupId: string; snapshotId: string; time: number }>();
  for (const item of input.snapshots) {
    if (!isRecord(item) || !isIdentifier(item.repository) || !isIdentifier(item.groupId) || !isIdentifier(item.snapshotId)) fail();
    const time = timestamp(item.timestamp);
    if (time === undefined) fail();
    const key = snapshotKey(item.repository, item.snapshotId);
    if (snapshots.has(key)) fail();
    snapshots.set(key, { repository: item.repository, groupId: item.groupId, snapshotId: item.snapshotId, time });
  }

  const decisions = new Map<string, boolean>();
  for (const item of input.decisions) {
    if (!isRecord(item) || (item.revision !== 'base' && item.revision !== 'head') || !isIdentifier(item.repository) || !isIdentifier(item.snapshotId) || typeof item.keep !== 'boolean') fail();
    const key = snapshotKey(item.repository, item.snapshotId);
    if (!snapshots.has(key)) fail();
    const decisionKey = JSON.stringify([item.revision, key]);
    if (decisions.has(decisionKey)) fail();
    decisions.set(decisionKey, item.keep);
  }

  const windows: Array<{ repository: string; groupId: string; windowId: string; start: number; end: number }> = [];
  const seenWindows = new Set<string>();
  for (const item of input.windows) {
    if (!isRecord(item) || !isIdentifier(item.repository) || !isIdentifier(item.groupId) || !isIdentifier(item.windowId)) fail();
    const start = timestamp(item.start);
    const end = timestamp(item.end);
    if (start === undefined || end === undefined || start > end) fail();
    const key = windowKey(item.repository, item.groupId, item.windowId);
    if (seenWindows.has(key)) fail();
    seenWindows.add(key);
    windows.push({ repository: item.repository, groupId: item.groupId, windowId: item.windowId, start, end });
  }

  const comparisons = windows.sort((a, b) => compareText(a.repository, b.repository) || compareText(a.groupId, b.groupId) || compareText(a.windowId, b.windowId)).map((window): ResticRetentionBucketComparison => {
    const inWindow = [...snapshots.values()].filter((s) => s.repository === window.repository && s.groupId === window.groupId && s.time >= window.start && s.time <= window.end);
    const count = (revision: 'base' | 'head') => inWindow.filter((s) => decisions.get(JSON.stringify([revision, snapshotKey(s.repository, s.snapshotId)])) === true).length;
    const baseSurvivingCount = count('base');
    const headSurvivingCount = count('head');
    const incomplete = !input.inventoryComplete || inWindow.some((s) => !decisions.has(JSON.stringify(['base', snapshotKey(s.repository, s.snapshotId)])) || !decisions.has(JSON.stringify(['head', snapshotKey(s.repository, s.snapshotId)])));
    return {
      repository: window.repository,
      groupId: window.groupId,
      windowId: window.windowId,
      status: incomplete ? 'unknown' : baseSurvivingCount > 0 && headSurvivingCount === 0 ? 'lost-last-retained-snapshot' : 'covered',
      baseSurvivingCount,
      headSurvivingCount,
      evidenceLevel: 'model_inferred',
    };
  });

  return {
    checkerVersion: RESTIC_RETENTION_BUCKETS_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    comparisons,
    findings: comparisons.filter((comparison) => comparison.status === 'lost-last-retained-snapshot' || comparison.status === 'unknown'),
    limitations: [...LIMITATIONS],
  };
}
