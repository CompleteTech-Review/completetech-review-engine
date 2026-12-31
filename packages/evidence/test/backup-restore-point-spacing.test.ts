import { describe, expect, it } from 'vitest';
import {
  BACKUP_RESTORE_POINT_SPACING_VERSION,
  compareBackupRestorePointSpacing,
  type BackupRestorePointSpacingInput,
  type RetainedRestorePoint,
} from '../src/backup-restore-point-spacing.js';

const requirement = { datasetId: 'orders', windowStartMs: 10, windowEndMs: 50, maxGapMs: 10 };
const point = (pointId: string, timestampMs: number, eligible = true): RetainedRestorePoint => ({
  pointId,
  timestampMs,
  eligible,
});
const baseline = [point('a', 10), point('b', 20), point('c', 30), point('d', 40), point('e', 50)];
const inventory = (points: readonly RetainedRestorePoint[], inventoryComplete = true) => ({
  inventoryComplete,
  datasets: [{ datasetId: 'orders', points }],
});
const input = {
  requirements: [requirement],
  before: inventory(baseline),
  after: inventory(baseline),
};
const compare = (overrides: Partial<BackupRestorePointSpacingInput> = {}) =>
  compareBackupRestorePointSpacing({ ...input, ...overrides });

describe('compareBackupRestorePointSpacing', () => {
  it('accepts equality and detects a missing middle point with both extremes unchanged', () => {
    const report = compare({ after: inventory(baseline.filter((p) => p.pointId !== 'c')) });
    const gap = {
      startMs: 20,
      endMs: 40,
      durationMs: 20,
      leftPointIds: ['b'],
      rightPointIds: ['d'],
      evidenceLevel: 'model_inferred',
    };
    expect(report).toMatchObject({
      checkerVersion: BACKUP_RESTORE_POINT_SPACING_VERSION,
      agentId: 'recovery-guard',
      evidenceLevel: 'model_inferred',
      beforeInventoryComplete: true,
      afterInventoryComplete: true,
      datasets: [
        {
          ...requirement,
          evidenceLevel: 'model_inferred',
          before: { status: 'within-limit', gaps: [], evidenceLevel: 'model_inferred' },
          after: { status: 'exceeded', gaps: [gap], evidenceLevel: 'model_inferred' },
          newlyUncovered: [gap],
        },
      ],
    });
    expect(report.limitations.join(' ')).toMatch(/no restore drill/i);
  });

  it('checks both window edges and uses only eligible in-window points', () => {
    const after = inventory([
      point('early', 9),
      point('ignored', 20, false),
      point('only', 21),
      point('last', 39),
      point('late', 51),
    ]);
    expect(compare({ after }).datasets[0]?.newlyUncovered).toMatchObject([
      { startMs: 10, endMs: 21, durationMs: 11, leftPointIds: [], rightPointIds: ['only'] },
      { startMs: 21, endMs: 39, durationMs: 18, leftPointIds: ['only'], rightPointIds: ['last'] },
      { startMs: 39, endMs: 50, durationMs: 11, leftPointIds: ['last'], rightPointIds: [] },
    ]);
  });

  it('uses the whole window when a complete inventory has no points for the dataset', () => {
    const after = { inventoryComplete: true, datasets: [] };
    expect(compare({ after }).datasets[0]?.newlyUncovered).toMatchObject([
      { startMs: 10, endMs: 50, durationMs: 40, leftPointIds: [], rightPointIds: [] },
    ]);
    expect(
      compare({ after, requirements: [{ ...requirement, maxGapMs: 40 }] }).datasets[0]?.after,
    ).toMatchObject({ status: 'within-limit', gaps: [] });
  });

  it('groups tied timestamps, keeps all eligible identities and does not mutate or echo extras', () => {
    const points = [
      point('z', 50),
      point('b', 10),
      point('a', 10),
      point('b', 10),
      point('x', 10, false),
      { ...point('y', 50), note: 'omit-me' },
    ];
    const original = structuredClone(points);
    const result = compare({ after: inventory(points) });
    expect(result.datasets[0]?.after.gaps).toMatchObject([
      { startMs: 10, endMs: 50, leftPointIds: ['a', 'b'], rightPointIds: ['y', 'z'] },
    ]);
    expect(JSON.stringify(result)).not.toContain('omit-me');
    expect(points).toEqual(original);
    expect(compare({ after: inventory(points.toReversed()) })).toEqual(result);
  });

  it('distinguishes new gaps from existing gaps in the same dataset, even if IDs change', () => {
    const before = inventory([point('a', 10), point('c', 30), point('d', 40), point('e', 50)]);
    const after = inventory([point('new', 10), point('c', 30), point('e', 50)]);
    const dataset = compare({ before, after }).datasets[0]!;
    expect(dataset.after.gaps).toHaveLength(2);
    expect(dataset.newlyUncovered).toMatchObject([{ startMs: 30, endMs: 50 }]);
    expect(compare({ before: inventory([]), after }).datasets[0]?.newlyUncovered).toEqual([]);
  });

  it('reports a widened gap once when the only intermediate point becomes ineligible', () => {
    const requirements = [{ ...requirement, windowStartMs: 0, windowEndMs: 100 }];
    const before = inventory([point('a', 9), point('b', 30), point('c', 100)]);
    const after = inventory([point('c', 100), point('b', 30, false), point('a', 9)]);
    const dataset = compare({ requirements, before, after }).datasets[0]!;
    expect(dataset.before.gaps).toMatchObject([
      { startMs: 9, endMs: 30 },
      { startMs: 30, endMs: 100 },
    ]);
    expect(dataset.newlyUncovered).toMatchObject([
      { startMs: 9, endMs: 100, leftPointIds: ['a'], rightPointIds: ['c'] },
    ]);
  });

  it('keeps datasets independent and never infers requirements from observations', () => {
    const requirements = [{ ...requirement, datasetId: 'audit', maxGapMs: 20 }, requirement];
    const after = {
      inventoryComplete: true,
      datasets: [
        { datasetId: 'orders', points: [point('c', 30)] },
        { datasetId: 'audit', points: [point('c', 30)] },
        { datasetId: 'other', points: baseline },
      ],
    };
    const result = compare({ requirements, after });
    expect(result.datasets).toMatchObject([
      { datasetId: 'audit', after: { status: 'within-limit' } },
      {
        datasetId: 'orders',
        after: {
          status: 'exceeded',
          gaps: [
            { startMs: 10, endMs: 30 },
            { startMs: 30, endMs: 50 },
          ],
        },
      },
    ]);
    expect(
      compare({
        requirements: requirements.toReversed(),
        after: {
          ...after,
          datasets: after.datasets.toReversed(),
        },
      }),
    ).toEqual(result);
  });

  it.each(['before', 'after'] as const)(
    'suppresses new gaps for incomplete %s inventory',
    (side) => {
      const result = compare({ after: inventory([]), [side]: inventory([], false) });
      const dataset = result.datasets[0]!;
      expect(dataset[side]).toMatchObject({
        status: 'unknown',
        uncertaintyReasons: ['incomplete-inventory'],
        gaps: [],
      });
      expect(dataset.newlyUncovered).toBeNull();
      expect(dataset[side === 'before' ? 'after' : 'before'].status).toBe(
        side === 'before' ? 'exceeded' : 'within-limit',
      );
    },
  );

  it('rejects invalid time order, unsafe arithmetic and malformed observations generically', () => {
    const invalid = [
      { requirements: [{ ...requirement, windowEndMs: 9 }] },
      { requirements: [{ ...requirement, windowStartMs: 50 }] },
      { requirements: [{ ...requirement, windowEndMs: Number.MAX_SAFE_INTEGER + 1 }] },
      { requirements: [{ ...requirement, maxGapMs: 0 }] },
      { requirements: [{ ...requirement, maxGapMs: 1.5 }] },
      { requirements: [requirement, requirement] },
      { requirements: new Array(1) },
      { before: { datasets: [] } },
      { before: inventory([point('a', 10), point('a', 11)]) },
      { after: inventory([point('a', 10), point('a', 10, false)]) },
      { after: inventory([point('bad/value', 12)]) },
      { after: inventory([point('a'.repeat(129), 12)]) },
      { after: inventory([point('a', 12.5)]) },
      { after: inventory([point('a', -1)]) },
      { after: inventory(new Array(1)) },
      {
        after: {
          inventoryComplete: true,
          datasets: [{ datasetId: 'orders', points: [{ pointId: 'a', timestampMs: 12 }] }],
        },
      },
      { after: { inventoryComplete: true, datasets: [null] } },
      {
        after: {
          inventoryComplete: true,
          datasets: [...input.after.datasets, ...input.after.datasets],
        },
      },
    ];
    for (const value of invalid) {
      expect(() => compare(value as Partial<BackupRestorePointSpacingInput>)).toThrow(
        /^invalid normalized input$/,
      );
    }
  });

  it('bounds raw inputs before deduplication and filtering', () => {
    const points = Array.from({ length: 1000 }, () => point('p', 0, false));
    const datasets = Array.from({ length: 1000 }, (_, i) => ({
      datasetId: 'd' + i,
      points: i < 10 ? points : [],
    }));
    const requirements = datasets.map(({ datasetId }) => ({ ...requirement, datasetId }));
    const after = { inventoryComplete: true, datasets };
    expect(compare({ requirements, after }).datasets).toHaveLength(1000);
    const extra = { datasetId: 'extra', points: [point('p', 1)] };
    for (const value of [
      { requirements: [...requirements, requirement] },
      { after: inventory([...points, point('q', 1)]) },
      { after: { ...after, datasets: [...datasets, { ...extra, points: [] }] } },
      { after: { ...after, datasets: [...datasets.slice(0, 10), extra] } },
    ]) {
      expect(() => compare(value)).toThrow(/^invalid normalized input$/);
    }
  });
});
