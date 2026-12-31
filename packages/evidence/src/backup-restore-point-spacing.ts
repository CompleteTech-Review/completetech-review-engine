/** Offline comparison of retained restore points against caller-supplied spacing limits. */
export const BACKUP_RESTORE_POINT_SPACING_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const POINT_LIMIT = 10000;

export interface RestorePointSpacingRequirement {
  readonly datasetId: string;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly maxGapMs: number;
}

export interface RetainedRestorePoint {
  readonly pointId: string;
  readonly timestampMs: number;
  readonly eligible: boolean;
}

export interface RestorePointInventory {
  readonly inventoryComplete: boolean;
  readonly datasets: readonly {
    readonly datasetId: string;
    readonly points: readonly RetainedRestorePoint[];
  }[];
}

export interface BackupRestorePointSpacingInput {
  readonly requirements: readonly RestorePointSpacingRequirement[];
  readonly before: RestorePointInventory;
  readonly after: RestorePointInventory;
}

export interface RestorePointGap {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly leftPointIds: readonly string[];
  readonly rightPointIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface RestorePointSpacingAssessment {
  readonly status: 'within-limit' | 'exceeded' | 'unknown';
  readonly uncertaintyReasons: readonly 'incomplete-inventory'[];
  readonly gaps: readonly RestorePointGap[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DatasetSpacingComparison extends RestorePointSpacingRequirement {
  readonly before: RestorePointSpacingAssessment;
  readonly after: RestorePointSpacingAssessment;
  readonly newlyUncovered: readonly RestorePointGap[] | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface BackupRestorePointSpacingReport {
  readonly checkerVersion: typeof BACKUP_RESTORE_POINT_SPACING_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly beforeInventoryComplete: boolean;
  readonly afterInventoryComplete: boolean;
  readonly datasets: readonly DatasetSpacingComparison[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function validateList(items: readonly unknown[]): void {
  if (!Array.isArray(items) || items.length > ITEM_LIMIT) fail();
  for (let i = 0; i < items.length; i++) {
    if (!Object.hasOwn(items, i) || !isRecord(items[i])) fail();
  }
}

function isTimestamp(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function indexInventory(inventory: RestorePointInventory) {
  if (!isRecord(inventory) || typeof inventory.inventoryComplete !== 'boolean') fail();
  validateList(inventory.datasets);
  const byDataset = new Map<string, RetainedRestorePoint[]>();
  let total = 0;
  for (const { datasetId, points } of inventory.datasets) {
    if (!isIdentifier(datasetId) || byDataset.has(datasetId)) fail();
    validateList(points);
    total += points.length;
    if (total > POINT_LIMIT) fail();

    const byId = new Map<string, RetainedRestorePoint>();
    for (const point of points) {
      const { pointId, timestampMs, eligible } = point;
      if (!isIdentifier(pointId) || !isTimestamp(timestampMs) || typeof eligible !== 'boolean')
        fail();
      const prior = byId.get(pointId);
      if (prior && (prior.timestampMs !== timestampMs || prior.eligible !== eligible)) fail();
      byId.set(pointId, point);
    }
    byDataset.set(datasetId, [...byId.values()]);
  }
  return byDataset;
}

function assess(
  { windowStartMs, windowEndMs, maxGapMs }: RestorePointSpacingRequirement,
  points: readonly RetainedRestorePoint[],
  inventoryComplete: boolean,
): RestorePointSpacingAssessment {
  if (!inventoryComplete) {
    return {
      status: 'unknown',
      uncertaintyReasons: ['incomplete-inventory'],
      gaps: [],
      evidenceLevel: 'model_inferred',
    };
  }

  // Seed both boundaries so real points there keep their IDs, even in a two-endpoint window.
  const byTime = new Map<number, string[]>([
    [windowStartMs, []],
    [windowEndMs, []],
  ]);
  for (const { pointId, timestampMs, eligible } of points) {
    if (!eligible || timestampMs < windowStartMs || timestampMs > windowEndMs) continue;
    const ids = byTime.get(timestampMs);
    if (ids) ids.push(pointId);
    else byTime.set(timestampMs, [pointId]);
  }
  for (const ids of byTime.values()) ids.sort();
  const times = [...byTime.keys()].sort((a, b) => a - b);
  const gaps: RestorePointGap[] = [];
  for (let i = 1; i < times.length; i++) {
    const startMs = times[i - 1]!;
    const endMs = times[i]!;
    const durationMs = endMs - startMs;
    if (durationMs > maxGapMs) {
      gaps.push({
        startMs,
        endMs,
        durationMs,
        leftPointIds: byTime.get(startMs)!,
        rightPointIds: byTime.get(endMs)!,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    status: gaps.length ? 'exceeded' : 'within-limit',
    uncertaintyReasons: [],
    gaps,
    evidenceLevel: 'model_inferred',
  };
}

function newlyUncovered(
  before: RestorePointSpacingAssessment,
  after: RestorePointSpacingAssessment,
) {
  if (before.status === 'unknown' || after.status === 'unknown') return null;
  // Gaps are ordered and disjoint. An unchanged or shortened old gap is not new.
  let i = 0;
  return after.gaps.filter(({ startMs, endMs }) => {
    while (i < before.gaps.length && before.gaps[i]!.endMs <= startMs) i++;
    const prior = before.gaps[i];
    return !prior || prior.startMs > startMs || prior.endMs < endMs;
  });
}

/**
 * The caller must authenticate each inventory, its completeness and point eligibility,
 * bind them to the reviewed snapshots and supply the same independent limits for both.
 */
export function compareBackupRestorePointSpacing(
  input: BackupRestorePointSpacingInput,
): BackupRestorePointSpacingReport {
  if (!isRecord(input)) fail();
  validateList(input.requirements);
  const requirements = new Map<string, RestorePointSpacingRequirement>();
  for (const { datasetId, windowStartMs, windowEndMs, maxGapMs } of input.requirements) {
    if (
      !isIdentifier(datasetId) ||
      requirements.has(datasetId) ||
      !isTimestamp(windowStartMs) ||
      !isTimestamp(windowEndMs) ||
      windowStartMs >= windowEndMs ||
      !Number.isSafeInteger(maxGapMs) ||
      maxGapMs <= 0
    )
      fail();
    requirements.set(datasetId, { datasetId, windowStartMs, windowEndMs, maxGapMs });
  }

  const previous = indexInventory(input.before);
  const current = indexInventory(input.after);
  const datasets: DatasetSpacingComparison[] = [];
  for (const datasetId of [...requirements.keys()].sort()) {
    const requirement = requirements.get(datasetId)!;
    const before = assess(
      requirement,
      previous.get(datasetId) ?? [],
      input.before.inventoryComplete,
    );
    const after = assess(requirement, current.get(datasetId) ?? [], input.after.inventoryComplete);
    datasets.push({
      ...requirement,
      before,
      after,
      newlyUncovered: newlyUncovered(before, after),
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    checkerVersion: BACKUP_RESTORE_POINT_SPACING_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    beforeInventoryComplete: input.before.inventoryComplete,
    afterInventoryComplete: input.after.inventoryComplete,
    datasets,
    limitations: [
      'Only supplied eligibility, assessment windows and spacing limits are used.',
      'Spacing cannot establish backup success, recoverability or RPO/RTO compliance.',
      'No restore drill, backup execution or live system access was performed.',
    ],
  };
}
