import { describe, expect, it } from 'vitest';
import { compareResticRetentionBuckets, type ResticRetentionBucketsInput } from '../src/restic-retention-buckets.js';

const snap = (repository: string, groupId: string, snapshotId: string, timestamp: string) => ({ repository, groupId, snapshotId, timestamp });
const keep = (revision: 'base' | 'head', repository: string, snapshotId: string, value: boolean) => ({ revision, repository, snapshotId, keep: value });
const window = (repository: string, groupId: string, windowId: string, start: string, end: string) => ({ repository, groupId, windowId, start, end });
const baseInput = (): ResticRetentionBucketsInput => ({
  inventoryComplete: true,
  snapshots: [
    snap('repo-a', 'db', 's1', '2025-01-01T00:00:00Z'),
    snap('repo-a', 'db', 's2', '2025-01-03T00:00:00Z'),
    snap('repo-a', 'db', 's3', '2025-01-05T00:00:00Z'),
    snap('repo-b', 'db', 's1', '2025-01-03T00:00:00Z'),
  ],
  decisions: [
    keep('base', 'repo-a', 's1', true), keep('base', 'repo-a', 's2', true), keep('base', 'repo-a', 's3', false),
    keep('head', 'repo-a', 's1', false), keep('head', 'repo-a', 's2', false), keep('head', 'repo-a', 's3', false),
    keep('base', 'repo-b', 's1', true), keep('head', 'repo-b', 's1', true),
  ],
  windows: [
    window('repo-a', 'db', 'overlap-a', '2025-01-01T00:00:00Z', '2025-01-03T00:00:00Z'),
    window('repo-a', 'db', 'overlap-b', '2025-01-03T00:00:00Z', '2025-01-05T00:00:00Z'),
    window('repo-b', 'db', 'same-id-other-repo', '2025-01-03T00:00:00Z', '2025-01-03T00:00:00Z'),
  ],
});

describe('compareResticRetentionBuckets', () => {
  it('counts retained snapshots in overlapping inclusive windows and reports loss of the last one', () => {
    const report = compareResticRetentionBuckets(baseInput());
    expect(report.comparisons.map(({ windowId, status, baseSurvivingCount, headSurvivingCount }) => ({ windowId, status, baseSurvivingCount, headSurvivingCount }))).toEqual([
      { windowId: 'overlap-a', status: 'lost-last-retained-snapshot', baseSurvivingCount: 2, headSurvivingCount: 0 },
      { windowId: 'overlap-b', status: 'lost-last-retained-snapshot', baseSurvivingCount: 1, headSurvivingCount: 0 },
      { windowId: 'same-id-other-repo', status: 'covered', baseSurvivingCount: 1, headSurvivingCount: 1 },
    ]);
    expect(report.findings).toHaveLength(2);
    expect(report.evidenceLevel).toBe('model_inferred');
  });

  it('does not report loss when a kept alternate snapshot survives in the window', () => {
    const input = baseInput();
    const decisions = input.decisions.map((decision) => decision.revision === 'head' && decision.repository === 'repo-a' && decision.snapshotId === 's2' ? { ...decision, keep: true } : decision);
    const result = compareResticRetentionBuckets({ ...input, decisions });
    expect(result.comparisons[0]).toMatchObject({ status: 'covered', baseSurvivingCount: 2, headSurvivingCount: 1 });
  });

  it('is invariant to reordered inventories and decisions', () => {
    const input = baseInput();
    expect(compareResticRetentionBuckets({ ...input, snapshots: [...input.snapshots].reverse(), decisions: [...input.decisions].reverse(), windows: [...input.windows].reverse() })).toEqual(compareResticRetentionBuckets(input));
  });

  it('marks partial decisions unknown while preserving observed surviving counts', () => {
    const input = baseInput();
    const decisions = input.decisions.filter((decision) => !(decision.revision === 'head' && decision.repository === 'repo-a' && decision.snapshotId === 's2'));
    expect(compareResticRetentionBuckets({ ...input, inventoryComplete: false, decisions }).comparisons[0]).toMatchObject({ status: 'unknown', baseSurvivingCount: 2, headSurvivingCount: 0 });
  });

  it('rejects ambiguous snapshot identity and inputs over the item limit', () => {
    const input = baseInput();
    expect(() => compareResticRetentionBuckets({ ...input, snapshots: [...input.snapshots, input.snapshots[0]!] })).toThrow('invalid normalized input');
    expect(() => compareResticRetentionBuckets({ ...input, snapshots: Array.from({ length: 1001 }, (_, index) => snap('repo-a', 'db', `s${index}`, '2025-01-01T00:00:00Z')) })).toThrow('invalid normalized input');
  });
});
