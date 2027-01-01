/** Offline comparison of caller-normalized successful Velero backup coverage windows. */
export const VELERO_SCHEDULE_RESTORE_GAP_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const RESOURCE_LIMIT = 1000;

export interface VeleroRestoreBackup {
  readonly resourceId: string;
  readonly destinationId: string;
  readonly completedAt: string;
  readonly expiresAt: string;
  readonly status: 'success';
}

export interface VeleroRestoreInventory {
  readonly inventoryComplete: boolean;
  readonly backups: readonly VeleroRestoreBackup[];
}

export interface VeleroScheduleRestoreGapInput {
  readonly interval: { readonly start: string; readonly end: string };
  readonly maximumAgeMs: number;
  readonly protectedResources: readonly { readonly resourceId: string }[];
  readonly baseline: VeleroRestoreInventory;
  readonly current: VeleroRestoreInventory;
}

export interface VeleroRestoreGapInterval {
  readonly start: string;
  readonly end: string;
  readonly destinations: readonly string[];
}

export interface VeleroResourceRestoreGap {
  readonly resourceId: string;
  readonly status: 'covered' | 'gap' | 'regression' | 'unknown';
  readonly gaps: readonly VeleroRestoreGapInterval[];
  readonly newlyUncoveredGaps: readonly VeleroRestoreGapInterval[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroScheduleRestoreGapReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_RESTORE_GAP_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly interval: { readonly start: string; readonly end: string };
  readonly maximumAgeMs: number;
  readonly baselineInventoryComplete: boolean;
  readonly currentInventoryComplete: boolean;
  readonly resources: readonly VeleroResourceRestoreGap[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Coverage is conditional on caller-supplied timestamps and normalized successful-backup records; no backup or restore execution is verified.',
  'Inventories, protected resources, completion times, expiration times, and completeness assertions are caller supplied and unauthenticated.',
  'The comparison models a copy as available from completion until the earlier of expiration or maximum-age expiry; intervals are half-open.',
  'No Velero schedule, cluster, storage destination, policy, sandbox, or live integration is accessed.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function instant(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    fail();
  const parsed = Date.parse(value);
  if (!Number.isSafeInteger(parsed) || new Date(parsed).toISOString() !== value) fail();
  return parsed;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface Copy {
  readonly destinationId: string;
  readonly start: number;
  readonly end: number;
}

function normalizeInventory(value: unknown, start: number, end: number, maximumAgeMs: number) {
  if (!record(value) || typeof value.inventoryComplete !== 'boolean' || !dense(value.backups))
    fail();
  if (value.backups.length > ITEM_LIMIT) fail();
  const byResource = new Map<string, Copy[]>();
  for (const item of value.backups) {
    if (
      !record(item) ||
      !identifier(item.resourceId) ||
      !identifier(item.destinationId) ||
      item.status !== 'success'
    )
      fail();
    const completedAt = instant(item.completedAt);
    const expiresAt = instant(item.expiresAt);
    if (expiresAt <= completedAt) fail();
    const freshnessEnd = BigInt(completedAt) + BigInt(maximumAgeMs);
    const end = freshnessEnd >= BigInt(expiresAt) ? expiresAt : Number(freshnessEnd);
    const copy = { destinationId: item.destinationId, start: completedAt, end };
    const copies = byResource.get(item.resourceId);
    if (copies) copies.push(copy);
    else byResource.set(item.resourceId, [copy]);
  }
  return { complete: value.inventoryComplete, byResource, start, end };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Compare baseline and current successful-copy coverage for the same resources and interval. */
export function reviewVeleroScheduleRestoreGaps(
  input: VeleroScheduleRestoreGapInput,
): VeleroScheduleRestoreGapReport {
  if (!record(input) || !record(input.interval)) fail();
  const start = instant(input.interval.start);
  const end = instant(input.interval.end);
  if (end <= start || !Number.isSafeInteger(input.maximumAgeMs) || input.maximumAgeMs < 1) fail();
  if (!dense(input.protectedResources) || input.protectedResources.length > RESOURCE_LIMIT) fail();
  const resources = new Set<string>();
  for (const item of input.protectedResources) {
    if (!record(item) || !identifier(item.resourceId) || resources.has(item.resourceId)) fail();
    resources.add(item.resourceId);
  }
  const baseline = normalizeInventory(input.baseline, start, end, input.maximumAgeMs);
  const current = normalizeInventory(input.current, start, end, input.maximumAgeMs);

  const assessments = [...resources]
    .sort(compareText)
    .map((resourceId): VeleroResourceRestoreGap => {
      if (!baseline.complete || !current.complete) {
        return {
          resourceId,
          status: 'unknown',
          gaps: [],
          newlyUncoveredGaps: [],
          evidenceLevel: 'model_inferred',
        };
      }
      const oldCopies = baseline.byResource.get(resourceId) ?? [];
      const newCopies = current.byResource.get(resourceId) ?? [];
      const boundaries = new Set<number>([start, end]);
      for (const copy of [...oldCopies, ...newCopies]) {
        if (copy.start > start && copy.start < end) boundaries.add(copy.start);
        if (copy.end > start && copy.end < end) boundaries.add(copy.end);
      }
      const points = [...boundaries].sort((a, b) => a - b);
      const gaps: VeleroRestoreGapInterval[] = [];
      const newlyUncoveredGaps: VeleroRestoreGapInterval[] = [];
      for (let i = 0; i + 1 < points.length; i += 1) {
        const left = points[i]!;
        const right = points[i + 1]!;
        const oldDestinations = [
          ...new Set(
            oldCopies.filter((c) => c.start <= left && c.end > left).map((c) => c.destinationId),
          ),
        ].sort(compareText);
        const newDestinations = [
          ...new Set(
            newCopies.filter((c) => c.start <= left && c.end > left).map((c) => c.destinationId),
          ),
        ].sort(compareText);
        if (newDestinations.length === 0) {
          gaps.push({ start: iso(left), end: iso(right), destinations: [] });
          if (oldDestinations.length > 0)
            newlyUncoveredGaps.push({
              start: iso(left),
              end: iso(right),
              destinations: oldDestinations,
            });
        }
      }
      return {
        resourceId,
        status:
          gaps.length === 0 ? 'covered' : newlyUncoveredGaps.length > 0 ? 'regression' : 'gap',
        gaps,
        newlyUncoveredGaps,
        evidenceLevel: 'model_inferred',
      };
    });

  return {
    checkerVersion: VELERO_SCHEDULE_RESTORE_GAP_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    interval: { start: iso(start), end: iso(end) },
    maximumAgeMs: input.maximumAgeMs,
    baselineInventoryComplete: baseline.complete,
    currentInventoryComplete: current.complete,
    resources: assessments,
    limitations: [...LIMITATIONS],
  };
}
