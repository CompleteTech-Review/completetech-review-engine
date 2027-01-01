import { describe, expect, it } from 'vitest';
import { compareResticRetentionTimezoneBuckets } from '../src/restic-retention-timezone-buckets.js';

const snapshot = (
  id: string,
  groupId: string,
  timestamp: string,
  beforeDayKey: string,
  afterDayKey: string,
) => ({ id, groupId, timestamp, beforeDayKey, afterDayKey });

describe('compareResticRetentionTimezoneBuckets', () => {
  it('finds a midnight crossing and names the newer replacement', () => {
    const report = compareResticRetentionTimezoneBuckets({
      historyComplete: true,
      snapshots: [
        snapshot('old', 'g', '2025-01-02T00:10:00Z', '2025-01-01', '2025-01-02'),
        snapshot('new', 'g', '2025-01-02T00:20:00Z', '2025-01-02', '2025-01-02'),
      ],
    });
    expect(report.beforeSelections.map((s) => s.snapshotId)).toEqual(['old', 'new']);
    expect(report.afterSelections.map((s) => s.snapshotId)).toEqual(['new']);
    expect(report.displaced).toEqual([
      expect.objectContaining({ snapshotId: 'old', replacementSnapshotId: 'new' }),
    ]);
  });

  it('uses exact instants when repeated local hours have different offsets', () => {
    const report = compareResticRetentionTimezoneBuckets({
      historyComplete: true,
      snapshots: [
        snapshot('first-hour', 'g', '2025-11-02T05:30:00Z', '2025-11-01', '2025-11-02'),
        snapshot('second-hour', 'g', '2025-11-02T06:30:00Z', '2025-11-02', '2025-11-02'),
      ],
    });
    expect(report.afterSelections).toEqual([
      expect.objectContaining({ snapshotId: 'second-hour', timestamp: '2025-11-02T06:30:00Z' }),
    ]);
    expect(report.displaced[0]).toMatchObject({
      snapshotId: 'first-hour',
      replacementSnapshotId: 'second-hour',
    });
  });

  it('keeps sparse days and independent groups separate', () => {
    const report = compareResticRetentionTimezoneBuckets({
      historyComplete: true,
      snapshots: [
        snapshot('a1', 'a', '2025-01-01T12:00:00Z', '2025-01-01', '2025-01-01'),
        snapshot('a3', 'a', '2025-01-03T12:00:00Z', '2025-01-03', '2025-01-03'),
        snapshot('b1', 'b', '2025-01-01T13:00:00Z', '2025-01-01', '2025-01-01'),
      ],
    });
    expect(report.beforeSelections.map((s) => `${s.groupId}/${s.snapshotId}`)).toEqual([
      'a/a1',
      'a/a3',
      'b/b1',
    ]);
    expect(report.displaced).toEqual([]);
  });

  it('marks an exact timestamp tie ambiguous without choosing a winner', () => {
    const report = compareResticRetentionTimezoneBuckets({
      historyComplete: true,
      snapshots: [
        snapshot('tie-a', 'g', '2025-01-01T12:00:00Z', '2025-01-01', '2025-01-02'),
        snapshot('tie-b', 'g', '2025-01-01T12:00:00Z', '2025-01-01', '2025-01-02'),
      ],
    });
    expect(report.afterSelections).toEqual([]);
    expect(report.ambiguities).toContainEqual(
      expect.objectContaining({
        groupId: 'g',
        dayKey: '2025-01-02',
        snapshotIds: ['tie-a', 'tie-b'],
      }),
    );
    expect(report.displaced).toEqual([]);
  });

  it('preserves sub-millisecond ordering for exact timestamp comparisons', () => {
    const report = compareResticRetentionTimezoneBuckets({
      historyComplete: true,
      snapshots: [
        snapshot('nano-a', 'g', '2025-01-01T12:00:00.000000001Z', '2025-01-01', '2025-01-01'),
        snapshot('nano-b', 'g', '2025-01-01T12:00:00.000000002Z', '2025-01-01', '2025-01-01'),
      ],
    });
    expect(report.afterSelections[0]?.snapshotId).toBe('nano-b');
    expect(report.ambiguities).toEqual([]);
  });

  it('marks observed displacements uncertain when history is incomplete', () => {
    const report = compareResticRetentionTimezoneBuckets({
      historyComplete: false,
      snapshots: [
        snapshot('old', 'g', '2025-01-02T00:10:00Z', '2025-01-01', '2025-01-02'),
        snapshot('new', 'g', '2025-01-02T00:20:00Z', '2025-01-02', '2025-01-02'),
      ],
    });
    expect(report.displaced[0]).toMatchObject({
      snapshotId: 'old',
      replacementSnapshotId: 'new',
      certainty: 'incomplete-history',
      evidenceLevel: 'model_inferred',
    });
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('rejects invalid timestamps and duplicate snapshot identities', () => {
    expect(() =>
      compareResticRetentionTimezoneBuckets({
        historyComplete: true,
        snapshots: [snapshot('bad', 'g', 'not-a-time', 'a', 'b')],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareResticRetentionTimezoneBuckets({
        historyComplete: true,
        snapshots: [
          snapshot('same', 'g', '2025-01-01T00:00:00Z', 'a', 'a'),
          snapshot('same', 'g', '2025-01-02T00:00:00Z', 'b', 'b'),
        ],
      }),
    ).toThrow('invalid normalized input');
  });
});
