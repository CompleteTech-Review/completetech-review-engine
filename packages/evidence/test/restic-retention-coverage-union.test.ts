import { describe, expect, it } from 'vitest';
import {
  RESTIC_RETENTION_COVERAGE_UNION_VERSION,
  reviewResticRetentionCoverageUnion,
  type ResticRetentionCoverageUnionInput,
  type ResticRetentionUnionRequirement,
  type ResticRetentionUnionRulePeriod,
  type ResticRetentionUnionRuleSelection,
  type ResticRetentionUnionSnapshot,
} from '../src/restic-retention-coverage-union.js';

const requireDistinct = (
  repository: string,
  hostId: string,
  groupId: string,
  minimumDistinctCount: number,
): ResticRetentionUnionRequirement => ({
  repository,
  hostId,
  groupId,
  minimumDistinctCount,
});

const snap = (snapshotId: string, timestamp?: string): ResticRetentionUnionSnapshot =>
  timestamp === undefined ? { snapshotId } : { snapshotId, timestamp };

const selectRule = (
  repository: string,
  hostId: string,
  groupId: string,
  ruleId: string,
  snapshots: readonly ResticRetentionUnionSnapshot[],
  line: number,
  options?: {
    file?: string;
    period?: ResticRetentionUnionRulePeriod;
    selectionComplete?: boolean;
    groupingStatus?: 'resolved' | 'unresolved';
  },
): ResticRetentionUnionRuleSelection => ({
  repository,
  hostId,
  groupId,
  ruleId,
  ...(options?.period === undefined ? {} : { period: options.period }),
  selectionComplete: options?.selectionComplete ?? true,
  groupingStatus: options?.groupingStatus ?? 'resolved',
  snapshots,
  source: { file: options?.file ?? 'backup/restic-retention.json', line },
});

const run = (input: ResticRetentionCoverageUnionInput) => reviewResticRetentionCoverageUnion(input);

describe('reviewResticRetentionCoverageUnion', () => {
  it('reports a newly unmet objective when daily and weekly selections converge with unchanged summed counts', () => {
    const input: ResticRetentionCoverageUnionInput = {
      requirements: [requireDistinct('repo-primary', 'host-a', 'pg-data', 5)],
      before: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-primary',
            'host-a',
            'pg-data',
            'keep-daily',
            [
              snap('snap-d1', '2026-01-01T00:00:00Z'),
              snap('snap-d2', '2026-01-02T00:00:00Z'),
              snap('snap-d3', '2026-01-03T00:00:00Z'),
            ],
            10,
            { period: 'daily' },
          ),
          selectRule(
            'repo-primary',
            'host-a',
            'pg-data',
            'keep-weekly',
            [
              snap('snap-d1', '2026-01-01T00:00:00Z'),
              snap('snap-w1', '2025-12-25T00:00:00Z'),
              snap('snap-w2', '2025-12-18T00:00:00Z'),
            ],
            11,
            { period: 'weekly' },
          ),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-primary',
            'host-a',
            'pg-data',
            'keep-daily',
            [
              snap('snap-d1', '2026-01-01T00:00:00Z'),
              snap('snap-d2', '2026-01-02T00:00:00Z'),
              snap('snap-d3', '2026-01-03T00:00:00Z'),
            ],
            20,
            { period: 'daily' },
          ),
          selectRule(
            'repo-primary',
            'host-a',
            'pg-data',
            'keep-weekly',
            [
              snap('snap-d1', '2026-01-01T00:00:00Z'),
              snap('snap-d2', '2026-01-02T00:00:00Z'),
              snap('snap-w1', '2025-12-25T00:00:00Z'),
            ],
            21,
            { period: 'weekly' },
          ),
        ],
      },
    };

    const report = run(input);
    expect(report.checkerVersion).toBe(RESTIC_RETENTION_COVERAGE_UNION_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.assessments).toHaveLength(1);

    const assessment = report.assessments[0]!;
    expect(assessment).toMatchObject({
      repository: 'repo-primary',
      hostId: 'host-a',
      groupId: 'pg-data',
      status: 'newly-unmet',
      minimumDistinctCount: 5,
      summedRuleCountUnchanged: true,
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(assessment.before).toEqual({
      unionSnapshotIds: ['snap-d1', 'snap-d2', 'snap-d3', 'snap-w1', 'snap-w2'],
      sharedSnapshotIds: ['snap-d1'],
      distinctCount: 5,
      summedRuleCount: 6,
      overlapCount: 1,
      meetsObjective: true,
      deficit: 0,
      ruleContributions: [
        {
          ruleId: 'keep-daily',
          period: 'daily',
          snapshotIds: ['snap-d1', 'snap-d2', 'snap-d3'],
          distinctCount: 3,
          sources: [{ file: 'backup/restic-retention.json', line: 10 }],
        },
        {
          ruleId: 'keep-weekly',
          period: 'weekly',
          snapshotIds: ['snap-d1', 'snap-w1', 'snap-w2'],
          distinctCount: 3,
          sources: [{ file: 'backup/restic-retention.json', line: 11 }],
        },
      ],
      sources: [
        { file: 'backup/restic-retention.json', line: 10 },
        { file: 'backup/restic-retention.json', line: 11 },
      ],
    });
    expect(assessment.after).toEqual({
      unionSnapshotIds: ['snap-d1', 'snap-d2', 'snap-d3', 'snap-w1'],
      sharedSnapshotIds: ['snap-d1', 'snap-d2'],
      distinctCount: 4,
      summedRuleCount: 6,
      overlapCount: 2,
      meetsObjective: false,
      deficit: 1,
      ruleContributions: [
        {
          ruleId: 'keep-daily',
          period: 'daily',
          snapshotIds: ['snap-d1', 'snap-d2', 'snap-d3'],
          distinctCount: 3,
          sources: [{ file: 'backup/restic-retention.json', line: 20 }],
        },
        {
          ruleId: 'keep-weekly',
          period: 'weekly',
          snapshotIds: ['snap-d1', 'snap-d2', 'snap-w1'],
          distinctCount: 3,
          sources: [{ file: 'backup/restic-retention.json', line: 21 }],
        },
      ],
      sources: [
        { file: 'backup/restic-retention.json', line: 20 },
        { file: 'backup/restic-retention.json', line: 21 },
      ],
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'newly-unmet',
      repository: 'repo-primary',
      hostId: 'host-a',
      groupId: 'pg-data',
      minimumDistinctCount: 5,
      beforeDistinctCount: 5,
      afterDistinctCount: 4,
      beforeSummedRuleCount: 6,
      afterSummedRuleCount: 6,
      beforeDeficit: 0,
      afterDeficit: 1,
      summedRuleCountUnchanged: true,
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(report.findings[0]?.summary).toContain('summed rule counts remained unchanged');
    expect(run(input)).toEqual(report);
  });

  it('deduplicates duplicate observations within a single rule and across repeated rule entries', () => {
    const report = run({
      requirements: [requireDistinct('repo-primary', 'host-a', 'app', 3)],
      before: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-primary',
            'host-a',
            'app',
            'keep-daily',
            [
              snap('snap-1', '2026-01-01T00:00:00Z'),
              snap('snap-1', '2026-01-01T00:00:00Z'),
              snap('snap-2', '2026-01-02T00:00:00Z'),
            ],
            5,
            { period: 'daily' },
          ),
          selectRule(
            'repo-primary',
            'host-a',
            'app',
            'keep-daily',
            [snap('snap-2', '2026-01-02T00:00:00Z'), snap('snap-3', '2026-01-03T00:00:00Z')],
            8,
            { period: 'daily', file: 'backup/a.json' },
          ),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-primary',
            'host-a',
            'app',
            'keep-daily',
            [snap('snap-1'), snap('snap-1'), snap('snap-2'), snap('snap-2')],
            12,
            { period: 'daily' },
          ),
        ],
      },
    });

    const assessment = report.assessments[0]!;
    expect(assessment.status).toBe('newly-unmet');
    expect(assessment.before?.distinctCount).toBe(3);
    expect(assessment.before?.summedRuleCount).toBe(3);
    expect(assessment.before?.overlapCount).toBe(0);
    expect(assessment.before?.sharedSnapshotIds).toEqual([]);
    expect(assessment.before?.ruleContributions).toEqual([
      {
        ruleId: 'keep-daily',
        period: 'daily',
        snapshotIds: ['snap-1', 'snap-2', 'snap-3'],
        distinctCount: 3,
        sources: [
          { file: 'backup/a.json', line: 8 },
          { file: 'backup/restic-retention.json', line: 5 },
        ],
      },
    ]);
    expect(assessment.after?.distinctCount).toBe(2);
    expect(assessment.after?.summedRuleCount).toBe(2);
    expect(assessment.after?.overlapCount).toBe(0);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.kind).toBe('newly-unmet');
  });

  it('keeps separate groups sharing a timestamp independent and never merges across repositories or hosts', () => {
    const sharedTs = '2026-01-01T00:00:00Z';
    const report = run({
      requirements: [
        requireDistinct('repo-a', 'host-1', 'db', 2),
        requireDistinct('repo-b', 'host-1', 'db', 2),
        requireDistinct('repo-a', 'host-2', 'db', 2),
      ],
      before: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-a',
            'host-1',
            'db',
            'keep-daily',
            [snap('snap-shared-id', sharedTs), snap('snap-a1-2', '2026-01-02T00:00:00Z')],
            1,
          ),
          selectRule(
            'repo-b',
            'host-1',
            'db',
            'keep-daily',
            [snap('snap-shared-id', sharedTs), snap('snap-b1-2', '2026-01-02T00:00:00Z')],
            2,
          ),
          selectRule('repo-a', 'host-2', 'db', 'keep-daily', [snap('snap-shared-id', sharedTs)], 3),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-a',
            'host-1',
            'db',
            'keep-daily',
            [snap('snap-shared-id', sharedTs), snap('snap-a1-2', '2026-01-02T00:00:00Z')],
            10,
          ),
          selectRule(
            'repo-b',
            'host-1',
            'db',
            'keep-daily',
            [snap('snap-shared-id', sharedTs)],
            11,
          ),
          selectRule(
            'repo-a',
            'host-2',
            'db',
            'keep-daily',
            [snap('snap-shared-id', sharedTs)],
            12,
          ),
        ],
      },
    });

    expect(
      report.assessments.map((a) => ({
        repository: a.repository,
        hostId: a.hostId,
        groupId: a.groupId,
        status: a.status,
        beforeDistinctCount: a.before?.distinctCount,
        afterDistinctCount: a.after?.distinctCount,
      })),
    ).toEqual([
      {
        repository: 'repo-a',
        hostId: 'host-1',
        groupId: 'db',
        status: 'met',
        beforeDistinctCount: 2,
        afterDistinctCount: 2,
      },
      {
        repository: 'repo-a',
        hostId: 'host-2',
        groupId: 'db',
        status: 'unchanged-deficit',
        beforeDistinctCount: 1,
        afterDistinctCount: 1,
      },
      {
        repository: 'repo-b',
        hostId: 'host-1',
        groupId: 'db',
        status: 'newly-unmet',
        beforeDistinctCount: 2,
        afterDistinctCount: 1,
      },
    ]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'newly-unmet',
      repository: 'repo-b',
      hostId: 'host-1',
      groupId: 'db',
    });
  });

  it('counts distinct snapshot IDs even when timestamps match within the same group', () => {
    const sharedTs = '2026-01-01T00:00:00Z';
    const report = run({
      requirements: [requireDistinct('repo-a', 'host-1', 'db', 2)],
      before: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-a',
            'host-1',
            'db',
            'keep-daily',
            [snap('snap-1', sharedTs), snap('snap-2', sharedTs)],
            1,
          ),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-a',
            'host-1',
            'db',
            'keep-daily',
            [snap('snap-1', sharedTs), snap('snap-2', sharedTs)],
            2,
          ),
        ],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'met',
      minimumDistinctCount: 2,
    });
    expect(report.assessments[0]?.before?.distinctCount).toBe(2);
    expect(report.assessments[0]?.after?.distinctCount).toBe(2);
    expect(report.findings).toEqual([]);
  });

  it('treats exact thresholds as met and emits no finding', () => {
    const report = run({
      requirements: [requireDistinct('repo-a', 'host-1', 'app', 3)],
      before: {
        inventoryComplete: true,
        selections: [
          selectRule('repo-a', 'host-1', 'app', 'r1', [snap('s1'), snap('s2')], 1),
          selectRule('repo-a', 'host-1', 'app', 'r2', [snap('s2'), snap('s3')], 2),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule('repo-a', 'host-1', 'app', 'r1', [snap('s1'), snap('s2')], 3),
          selectRule('repo-a', 'host-1', 'app', 'r2', [snap('s2'), snap('s3')], 4),
        ],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'met',
      minimumDistinctCount: 3,
      summedRuleCountUnchanged: true,
    });
    expect(report.assessments[0]?.before?.distinctCount).toBe(3);
    expect(report.assessments[0]?.after?.distinctCount).toBe(3);
    expect(report.findings).toEqual([]);
  });

  it('keeps unchanged deficits from being reported as newly unmet', () => {
    const report = run({
      requirements: [requireDistinct('repo-a', 'host-1', 'app', 5)],
      before: {
        inventoryComplete: true,
        selections: [
          selectRule('repo-a', 'host-1', 'app', 'daily', [snap('s1'), snap('s2')], 1),
          selectRule('repo-a', 'host-1', 'app', 'weekly', [snap('s2'), snap('s3')], 2),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule('repo-a', 'host-1', 'app', 'daily', [snap('s1'), snap('s2')], 3),
          selectRule('repo-a', 'host-1', 'app', 'weekly', [snap('s1'), snap('s3')], 4),
        ],
      },
    });

    const assessment = report.assessments[0]!;
    expect(assessment.status).toBe('unchanged-deficit');
    expect(assessment.before?.deficit).toBe(2);
    expect(assessment.after?.deficit).toBe(2);
    expect(assessment.summedRuleCountUnchanged).toBe(true);
    expect(report.findings).toEqual([]);
  });

  it('reports worsened and improved deficits accurately', () => {
    const report = run({
      requirements: [
        requireDistinct('repo-a', 'host-1', 'improved', 5),
        requireDistinct('repo-a', 'host-1', 'worsened', 5),
      ],
      before: {
        inventoryComplete: true,
        selections: [
          selectRule('repo-a', 'host-1', 'improved', 'r1', [snap('s1'), snap('s2')], 1),
          selectRule('repo-a', 'host-1', 'worsened', 'r1', [snap('s1'), snap('s2'), snap('s3')], 2),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule(
            'repo-a',
            'host-1',
            'improved',
            'r1',
            [snap('s1'), snap('s2'), snap('s3'), snap('s4')],
            3,
          ),
          selectRule('repo-a', 'host-1', 'worsened', 'r1', [snap('s1'), snap('s2')], 4),
        ],
      },
    });

    const byGroup = new Map(report.assessments.map((a) => [a.groupId, a]));
    expect(byGroup.get('improved')?.status).toBe('improved-deficit');
    expect(byGroup.get('worsened')?.status).toBe('worsened-deficit');
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'worsened-deficit',
      groupId: 'worsened',
      beforeDeficit: 2,
      afterDeficit: 3,
    });
  });

  it('marks incomplete selections, incomplete inventories, and unresolved groupings as unknown', () => {
    const report = run({
      requirements: [
        requireDistinct('repo-a', 'host-1', 'incomplete-selection', 2),
        requireDistinct('repo-a', 'host-1', 'unresolved-group', 2),
      ],
      before: {
        inventoryComplete: false,
        selections: [
          selectRule(
            'repo-a',
            'host-1',
            'incomplete-selection',
            'daily',
            [snap('s1'), snap('s2')],
            1,
          ),
          selectRule('repo-a', 'host-1', 'unresolved-group', 'daily', [snap('s1'), snap('s2')], 2, {
            groupingStatus: 'unresolved',
          }),
        ],
      },
      after: {
        inventoryComplete: true,
        selections: [
          selectRule('repo-a', 'host-1', 'incomplete-selection', 'daily', [snap('s1')], 3, {
            selectionComplete: false,
          }),
          selectRule('repo-a', 'host-1', 'unresolved-group', 'daily', [snap('s1')], 4),
        ],
      },
    });

    const byGroup = new Map(report.assessments.map((a) => [a.groupId, a]));
    expect(byGroup.get('incomplete-selection')).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['incomplete-after-selection', 'incomplete-before-inventory'],
    });
    expect(byGroup.get('unresolved-group')).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['incomplete-before-inventory', 'unresolved-before-grouping'],
    });
    expect(report.findings.map((f) => ({ groupId: f.groupId, kind: f.kind }))).toEqual([
      { groupId: 'incomplete-selection', kind: 'unknown' },
      { groupId: 'unresolved-group', kind: 'unknown' },
    ]);
  });

  it('marks scopes without a requirement as unknown with missing-requirement', () => {
    const report = run({
      requirements: [],
      before: {
        inventoryComplete: true,
        selections: [selectRule('repo-a', 'host-1', 'orphan', 'daily', [snap('s1')], 1)],
      },
      after: {
        inventoryComplete: true,
        selections: [selectRule('repo-a', 'host-1', 'orphan', 'daily', [snap('s1')], 2)],
      },
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['missing-requirement'],
    });
    expect(report.findings[0]?.kind).toBe('unknown');
  });

  it('rejects malformed, duplicate-required, sparse, and oversized inputs generically', () => {
    expect(() =>
      run({
        requirements: [
          requireDistinct('repo-a', 'host-1', 'app', 2),
          requireDistinct('repo-a', 'host-1', 'app', 3),
        ],
        before: { inventoryComplete: true, selections: [] },
        after: { inventoryComplete: true, selections: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        requirements: [requireDistinct('repo-a', 'host-1', 'app', 0)],
        before: { inventoryComplete: true, selections: [] },
        after: { inventoryComplete: true, selections: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        requirements: Array.from({ length: 1001 }, (_, i) =>
          requireDistinct(`repo-${i}`, 'host-1', 'app', 1),
        ),
        before: { inventoryComplete: true, selections: [] },
        after: { inventoryComplete: true, selections: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        requirements: [requireDistinct('repo-a', 'host-1', 'app', 1)],
        before: {
          inventoryComplete: true,
          selections: [
            selectRule('repo-a', 'host-1', 'app', 'daily', [snap('s1', 'not-a-timestamp')], 1),
          ],
        },
        after: { inventoryComplete: true, selections: [] },
      }),
    ).toThrow(/^invalid normalized input$/);
  });
});
