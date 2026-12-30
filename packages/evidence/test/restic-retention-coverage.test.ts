import { describe, expect, it } from 'vitest';
import {
  RESTIC_RETENTION_COVERAGE_VERSION,
  reviewResticRetentionCoverage,
  type RequiredResticRetention,
  type ResticGroupingStatus,
  type ResticRetentionCoverageInput,
  type ResticRetentionDeclaration,
  type ResticRetentionPeriod,
  type ResticRetentionValue,
} from '../src/restic-retention-coverage.js';

const requireRetention = (
  repository: string,
  hostId: string,
  groupId: string,
  period: ResticRetentionPeriod,
  minimumCount: number,
): RequiredResticRetention => ({
  repository,
  hostId,
  groupId,
  period,
  minimumCount,
});

const declareRetention = (
  repository: string,
  hostId: string,
  groupId: string,
  period: ResticRetentionPeriod,
  value: ResticRetentionValue,
  line: number,
  options?: {
    file?: string;
    groupingStatus?: ResticGroupingStatus;
  },
): ResticRetentionDeclaration => ({
  repository,
  hostId,
  groupId,
  period,
  groupingStatus: options?.groupingStatus ?? 'resolved',
  value,
  source: { file: options?.file ?? 'backup/restic-forget.yaml', line },
});

const run = (input: ResticRetentionCoverageInput) => reviewResticRetentionCoverage(input);

describe('reviewResticRetentionCoverage', () => {
  it('accepts thresholds at exact equality as sufficient and emits no findings', () => {
    const input: ResticRetentionCoverageInput = {
      inventoryComplete: true,
      requirements: [
        requireRetention('repo-primary', 'host-a', 'pg-data', 'daily', 7),
        requireRetention('repo-primary', 'host-a', 'pg-data', 'weekly', 4),
      ],
      declarations: [
        declareRetention(
          'repo-primary',
          'host-a',
          'pg-data',
          'daily',
          { kind: 'count', value: 7 },
          10,
        ),
        declareRetention(
          'repo-primary',
          'host-a',
          'pg-data',
          'weekly',
          { kind: 'count', value: 4 },
          11,
        ),
      ],
    };

    const report = run(input);
    expect(report.checkerVersion).toBe(RESTIC_RETENTION_COVERAGE_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.assessments).toEqual([
      {
        repository: 'repo-primary',
        hostId: 'host-a',
        groupId: 'pg-data',
        period: 'daily',
        status: 'sufficient',
        retentionKind: 'count',
        declaredCount: 7,
        minimumCount: 7,
        sources: [{ file: 'backup/restic-forget.yaml', line: 10 }],
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
      {
        repository: 'repo-primary',
        hostId: 'host-a',
        groupId: 'pg-data',
        period: 'weekly',
        status: 'sufficient',
        retentionKind: 'count',
        declaredCount: 4,
        minimumCount: 4,
        sources: [{ file: 'backup/restic-forget.yaml', line: 11 }],
        uncertaintyReasons: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.findings).toEqual([]);
    expect(run(input)).toEqual(report);
  });

  it('distinguishes unlimited retention from a confirmed shortfall and emits bounded shortfall findings', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [
        requireRetention('repo-primary', 'host-a', 'pg-data', 'daily', 7),
        requireRetention('repo-primary', 'host-a', 'pg-data', 'yearly', 3),
      ],
      declarations: [
        declareRetention(
          'repo-primary',
          'host-a',
          'pg-data',
          'daily',
          { kind: 'count', value: 3 },
          14,
        ),
        declareRetention('repo-primary', 'host-a', 'pg-data', 'yearly', { kind: 'unlimited' }, 15),
      ],
    });

    expect(report.assessments.map((a) => ({ period: a.period, status: a.status }))).toEqual([
      { period: 'daily', status: 'shortfall' },
      { period: 'yearly', status: 'unlimited' },
    ]);
    expect(report.assessments[1]).toMatchObject({
      status: 'unlimited',
      retentionKind: 'unlimited',
      minimumCount: 3,
      sources: [{ file: 'backup/restic-forget.yaml', line: 15 }],
      evidenceLevel: 'model_inferred',
    });
    expect(report.assessments[1]).not.toHaveProperty('declaredCount');
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'shortfall',
      repository: 'repo-primary',
      hostId: 'host-a',
      groupId: 'pg-data',
      period: 'daily',
      declaredCount: 3,
      minimumCount: 7,
      sources: [{ file: 'backup/restic-forget.yaml', line: 14 }],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports a missing required period in a complete policy as missing and in an incomplete policy as unknown', () => {
    const completeReport = run({
      inventoryComplete: true,
      requirements: [
        requireRetention('repo-primary', 'host-a', 'app', 'daily', 7),
        requireRetention('repo-primary', 'host-a', 'app', 'weekly', 4),
      ],
      declarations: [
        declareRetention('repo-primary', 'host-a', 'app', 'daily', { kind: 'count', value: 7 }, 5),
      ],
    });

    expect(completeReport.assessments[1]).toMatchObject({
      period: 'weekly',
      status: 'missing',
      minimumCount: 4,
      sources: [],
      uncertaintyReasons: [],
      evidenceLevel: 'model_inferred',
    });
    expect(completeReport.findings).toHaveLength(1);
    expect(completeReport.findings[0]).toMatchObject({
      kind: 'missing',
      period: 'weekly',
      minimumCount: 4,
      sources: [],
      evidenceLevel: 'model_inferred',
    });

    const incompleteReport = run({
      inventoryComplete: false,
      requirements: [requireRetention('repo-primary', 'host-a', 'app', 'weekly', 4)],
      declarations: [],
    });
    expect(incompleteReport.assessments[0]).toMatchObject({
      period: 'weekly',
      status: 'unknown',
      uncertaintyReasons: ['incomplete-inventory', 'missing-declaration'],
    });
    expect(incompleteReport.findings[0]?.kind).toBe('unknown');
  });

  it('never adds overlapping retention periods together or assumes one group protects another', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [
        requireRetention('repo-primary', 'host-a', 'group-a', 'daily', 7),
        requireRetention('repo-primary', 'host-a', 'group-b', 'daily', 7),
      ],
      declarations: [
        // 4 daily + 4 weekly = 8 total snapshots, but weekly must never be added to daily.
        declareRetention(
          'repo-primary',
          'host-a',
          'group-a',
          'daily',
          { kind: 'count', value: 4 },
          2,
        ),
        declareRetention(
          'repo-primary',
          'host-a',
          'group-a',
          'weekly',
          { kind: 'count', value: 4 },
          3,
        ),
        // group-b has no declaration and must not inherit group-a.
      ],
    });

    const byKey = new Map(report.assessments.map((a) => [`${a.groupId}:${a.period}`, a]));
    expect(byKey.get('group-a:daily')?.status).toBe('shortfall');
    expect(byKey.get('group-a:daily')?.declaredCount).toBe(4);
    expect(byKey.get('group-a:weekly')).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['missing-requirement'],
    });
    expect(byKey.get('group-b:daily')?.status).toBe('missing');
  });

  it('keeps an unresolved grouping rule unknown even when the declared count meets the minimum', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [requireRetention('repo-primary', 'host-a', 'app', 'daily', 7)],
      declarations: [
        declareRetention(
          'repo-primary',
          'host-a',
          'app',
          'daily',
          { kind: 'count', value: 14 },
          20,
          {
            groupingStatus: 'unresolved',
          },
        ),
      ],
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'unknown',
      retentionKind: 'count',
      declaredCount: 14,
      minimumCount: 7,
      sources: [{ file: 'backup/restic-forget.yaml', line: 20 }],
      uncertaintyReasons: ['unresolved-grouping-rule'],
      evidenceLevel: 'model_inferred',
    });
    expect(report.findings[0]).toMatchObject({
      kind: 'unknown',
      uncertaintyReasons: ['unresolved-grouping-rule'],
      sources: [{ file: 'backup/restic-forget.yaml', line: 20 }],
    });
  });

  it('marks duplicate conflicting declarations unknown and preserves all source locations', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [
        requireRetention('repo-primary', 'host-a', 'app', 'daily', 7),
        requireRetention('repo-primary', 'host-a', 'app', 'monthly', 6),
      ],
      declarations: [
        declareRetention(
          'repo-primary',
          'host-a',
          'app',
          'daily',
          { kind: 'count', value: 14 },
          30,
          {
            file: 'backup/b.yaml',
          },
        ),
        declareRetention(
          'repo-primary',
          'host-a',
          'app',
          'daily',
          { kind: 'count', value: 3 },
          12,
          {
            file: 'backup/a.yaml',
          },
        ),
        declareRetention('repo-primary', 'host-a', 'app', 'monthly', { kind: 'unlimited' }, 40),
        declareRetention(
          'repo-primary',
          'host-a',
          'app',
          'monthly',
          { kind: 'count', value: 6 },
          41,
        ),
      ],
    });

    expect(report.assessments[0]).toMatchObject({
      period: 'daily',
      status: 'unknown',
      uncertaintyReasons: ['conflicting-declarations'],
      sources: [
        { file: 'backup/a.yaml', line: 12 },
        { file: 'backup/b.yaml', line: 30 },
      ],
    });
    expect(report.assessments[0]).not.toHaveProperty('declaredCount');
    expect(report.assessments[1]).toMatchObject({
      period: 'monthly',
      status: 'unknown',
      uncertaintyReasons: ['conflicting-declarations'],
      sources: [
        { file: 'backup/restic-forget.yaml', line: 40 },
        { file: 'backup/restic-forget.yaml', line: 41 },
      ],
    });
    expect(report.findings).toHaveLength(2);
  });

  it('isolates two repositories sharing the same host and group', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [
        requireRetention('repo-a', 'shared-host', 'db', 'daily', 7),
        requireRetention('repo-b', 'shared-host', 'db', 'daily', 7),
      ],
      declarations: [
        declareRetention('repo-a', 'shared-host', 'db', 'daily', { kind: 'count', value: 14 }, 8),
        declareRetention('repo-b', 'shared-host', 'db', 'daily', { kind: 'count', value: 2 }, 18),
      ],
    });

    expect(
      report.assessments.map((a) => ({
        repository: a.repository,
        hostId: a.hostId,
        status: a.status,
        declaredCount: a.declaredCount,
      })),
    ).toEqual([
      { repository: 'repo-a', hostId: 'shared-host', status: 'sufficient', declaredCount: 14 },
      { repository: 'repo-b', hostId: 'shared-host', status: 'shortfall', declaredCount: 2 },
    ]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'shortfall',
      repository: 'repo-b',
      hostId: 'shared-host',
      sources: [{ file: 'backup/restic-forget.yaml', line: 18 }],
    });
  });

  it('rejects duplicate requirements, invalid bounds, and malformed values generically', () => {
    expect(() =>
      run({
        inventoryComplete: true,
        requirements: [
          requireRetention('repo-a', 'host-a', 'app', 'daily', 7),
          requireRetention('repo-a', 'host-a', 'app', 'daily', 14),
        ],
        declarations: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requirements: [requireRetention('repo-a', 'host-a', 'app', 'daily', 0)],
        declarations: [],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requirements: [],
        declarations: [
          declareRetention('repo-a', 'host-a', 'app', 'daily', { kind: 'count', value: -1 }, 1),
        ],
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      run({
        inventoryComplete: true,
        requirements: Array.from({ length: 1001 }, (_, i) =>
          requireRetention(`repo-${i}`, 'host-a', 'app', 'daily', 1),
        ),
        declarations: [],
      }),
    ).toThrow(/^invalid normalized input$/);
  });

  it('treats unknown retention value as unknown and keeps zero count as a shortfall', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [
        requireRetention('repo-a', 'host-a', 'app', 'daily', 7),
        requireRetention('repo-a', 'host-a', 'app', 'hourly', 12),
      ],
      declarations: [
        declareRetention('repo-a', 'host-a', 'app', 'daily', { kind: 'unknown' }, 5),
        declareRetention('repo-a', 'host-a', 'app', 'hourly', { kind: 'count', value: 0 }, 6),
      ],
    });

    expect(report.assessments[0]).toMatchObject({
      period: 'daily',
      status: 'unknown',
      uncertaintyReasons: ['unknown-retention-value'],
    });
    expect(report.assessments[1]).toMatchObject({
      period: 'hourly',
      status: 'shortfall',
      declaredCount: 0,
      minimumCount: 12,
    });
  });

  it('accepts identical duplicate declarations without reporting a conflict', () => {
    const report = run({
      inventoryComplete: true,
      requirements: [requireRetention('repo-a', 'host-a', 'app', 'daily', 7)],
      declarations: [
        declareRetention('repo-a', 'host-a', 'app', 'daily', { kind: 'count', value: 7 }, 2),
        declareRetention('repo-a', 'host-a', 'app', 'daily', { kind: 'count', value: 7 }, 9),
      ],
    });

    expect(report.assessments[0]).toMatchObject({
      status: 'sufficient',
      declaredCount: 7,
      minimumCount: 7,
      sources: [
        { file: 'backup/restic-forget.yaml', line: 2 },
        { file: 'backup/restic-forget.yaml', line: 9 },
      ],
      uncertaintyReasons: [],
    });
    expect(report.findings).toEqual([]);
  });
});
