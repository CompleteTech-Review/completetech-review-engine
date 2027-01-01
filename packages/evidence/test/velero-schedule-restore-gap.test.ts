import { describe, expect, it } from 'vitest';
import {
  reviewVeleroScheduleRestoreGaps,
  type VeleroRestoreBackup,
  type VeleroRestoreInventory,
} from '../src/velero-schedule-restore-gap.js';

const t = (minutes: number) => new Date(Date.UTC(2025, 0, 1, 0, minutes)).toISOString();
const copy = (
  resourceId: string,
  destinationId: string,
  completed: number,
  expires: number,
): VeleroRestoreBackup => ({
  resourceId,
  destinationId,
  completedAt: t(completed),
  expiresAt: t(expires),
  status: 'success',
});
const inventory = (
  backups: readonly VeleroRestoreBackup[],
  inventoryComplete = true,
): VeleroRestoreInventory => ({ inventoryComplete, backups });
const run = (baseline: VeleroRestoreInventory, current: VeleroRestoreInventory) =>
  reviewVeleroScheduleRestoreGaps({
    interval: { start: t(0), end: t(60) },
    maximumAgeMs: 90 * 60_000,
    protectedResources: [{ resourceId: 'db-main' }],
    baseline,
    current,
  });

describe('reviewVeleroScheduleRestoreGaps', () => {
  it('finds a newly uncovered interval between healthy destinations', () => {
    const report = run(
      inventory([copy('db-main', 'old-a', -30, 20), copy('db-main', 'old-b', 20, 90)]),
      inventory([copy('db-main', 'new-a', -30, 20), copy('db-main', 'new-b', 25, 90)]),
    );
    expect(report.resources[0]).toMatchObject({
      status: 'regression',
      gaps: [{ start: t(20), end: t(25), destinations: [] }],
      newlyUncoveredGaps: [{ start: t(20), end: t(25), destinations: ['old-b'] }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('treats simultaneous expiry and replacement as continuous coverage', () => {
    const report = run(
      inventory([copy('db-main', 'a', 0, 30), copy('db-main', 'b', 30, 90)]),
      inventory([copy('db-main', 'x', 0, 30), copy('db-main', 'y', 30, 90)]),
    );
    expect(report.resources[0]).toMatchObject({
      status: 'covered',
      gaps: [],
      newlyUncoveredGaps: [],
    });
  });

  it('reports a gap at the interval start and does not call it newly uncovered', () => {
    const report = run(
      inventory([copy('db-main', 'old', 10, 90)]),
      inventory([copy('db-main', 'new', 10, 90)]),
    );
    expect(report.resources[0]).toMatchObject({
      status: 'gap',
      gaps: [{ start: t(0), end: t(10), destinations: [] }],
      newlyUncoveredGaps: [],
    });
  });

  it('treats an omitted resource inventory as a gap only when inventories are complete', () => {
    expect(run(inventory([]), inventory([])).resources[0]).toMatchObject({ status: 'gap' });
    expect(run(inventory([], false), inventory([])).resources[0]).toMatchObject({
      status: 'unknown',
      gaps: [],
    });
  });

  it('uses maximum age even when a copy has a later expiration', () => {
    const report = reviewVeleroScheduleRestoreGaps({
      interval: { start: t(0), end: t(60) },
      maximumAgeMs: 30 * 60_000,
      protectedResources: [{ resourceId: 'db-main' }],
      baseline: inventory([copy('db-main', 'old', -15, 90)]),
      current: inventory([copy('db-main', 'fresh', -15, 90)]),
    });
    expect(report.resources[0]).toMatchObject({
      status: 'gap',
      gaps: [{ start: t(15), end: t(60), destinations: [] }],
    });
  });

  it('is deterministic across input order and validates malformed and incomplete records', () => {
    const a = copy('db-main', 'a', -30, 20);
    const b = copy('db-main', 'b', 20, 90);
    expect(run(inventory([a, b]), inventory([b, a]))).toEqual(
      run(inventory([b, a]), inventory([a, b])),
    );
    expect(() => run(inventory([{ ...a, completedAt: 'not-a-time' }]), inventory([]))).toThrow(
      /^invalid normalized input$/,
    );
    expect(() =>
      run(inventory([{ ...a, status: 'failed' } as unknown as VeleroRestoreBackup]), inventory([])),
    ).toThrow(/^invalid normalized input$/);
    expect(() => run(inventory([a, a]), inventory([]))).not.toThrow();
    expect(() =>
      reviewVeleroScheduleRestoreGaps({
        interval: { start: t(1), end: t(0) },
        maximumAgeMs: 1,
        protectedResources: [{ resourceId: 'db-main' }],
        baseline: inventory([]),
        current: inventory([]),
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
