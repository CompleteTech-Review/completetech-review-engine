import { describe, expect, it } from 'vitest';
import {
  RESTIC_RETENTION_GROUP_SPLITS_LIMITS,
  RESTIC_RETENTION_GROUP_SPLITS_VERSION,
  reviewResticRetentionGroupSplits,
  type ResticGroupRetentionDeclaration,
  type ResticGroupSplitSourceLocation,
  type ResticRetentionGroupSplitsInput,
  type ResticSnapshotGroup,
} from '../src/restic-retention-group-splits.js';

const loc = (file: string, line: number): ResticGroupSplitSourceLocation => ({ file, line });

const group = (
  repository: string,
  hostId: string,
  groupId: string,
  sourceIds: readonly string[],
  source: ResticGroupSplitSourceLocation = loc('backup/groups.yaml', 10),
): ResticSnapshotGroup => ({
  repository,
  hostId,
  groupId,
  sourceIds,
  source,
});

const decl = (
  repository: string,
  hostId: string,
  groupId: string,
  policyId: string,
  coverage: ResticGroupRetentionDeclaration['coverage'],
  options?: {
    filterScope?: ResticGroupRetentionDeclaration['filterScope'];
    source?: ResticGroupSplitSourceLocation;
  },
): ResticGroupRetentionDeclaration => ({
  repository,
  hostId,
  groupId,
  policyId,
  filterScope: options?.filterScope ?? 'resolved',
  coverage,
  source: options?.source ?? loc('backup/retention.yaml', 20),
});

describe('reviewResticRetentionGroupSplits', () => {
  it('accepts a fully covered split with no findings or affected members', () => {
    const input: ResticRetentionGroupSplitsInput = {
      base: {
        inventoryComplete: true,
        groups: [
          group('repo-primary', 'host-a', 'app-all', ['src-2', 'src-1'], loc('base.yaml', 5)),
        ],
        declarations: [
          decl('repo-primary', 'host-a', 'app-all', 'pol-main', 'protected', {
            source: loc('base-policy.yaml', 12),
          }),
        ],
      },
      head: {
        inventoryComplete: true,
        groups: [
          group('repo-primary', 'host-a', 'app-core', ['src-1'], loc('head.yaml', 8)),
          group('repo-primary', 'host-a', 'app-logs', ['src-2'], loc('head.yaml', 14)),
        ],
        declarations: [
          decl('repo-primary', 'host-a', 'app-core', 'pol-core', 'protected', {
            source: loc('head-policy.yaml', 3),
          }),
          decl('repo-primary', 'host-a', 'app-logs', 'pol-logs', 'protected', {
            source: loc('head-policy.yaml', 9),
          }),
        ],
      },
    };

    const report = reviewResticRetentionGroupSplits(input);
    expect(report.checkerVersion).toBe(RESTIC_RETENTION_GROUP_SPLITS_VERSION);
    expect(report.agentId).toBe('recovery-guard');
    expect(report.evidenceLevel).toBe('model_inferred');
    expect(report.groupAssessments).toEqual([
      {
        repository: 'repo-primary',
        hostId: 'host-a',
        baseGroupId: 'app-all',
        status: 'covered-split',
        split: true,
        childGroupIds: ['app-core', 'app-logs'],
        protectedSourceIds: ['src-1', 'src-2'],
        uncoveredSourceIds: [],
        unknownSourceIds: [],
        missingSourceIds: [],
        uncertaintyReasons: [],
        basePolicySources: [loc('base-policy.yaml', 12), loc('base.yaml', 5)],
        headPolicySources: [
          loc('head-policy.yaml', 3),
          loc('head-policy.yaml', 9),
          loc('head.yaml', 8),
          loc('head.yaml', 14),
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.affectedMembers).toEqual([]);
    expect(report.findings).toEqual([]);
    expect(report.limitations.length).toBeGreaterThan(0);
    // Deterministic across repeated runs.
    expect(reviewResticRetentionGroupSplits(input)).toEqual(report);
  });

  it('detects one uncovered child even when another child group remains protected', () => {
    const report = reviewResticRetentionGroupSplits({
      base: {
        inventoryComplete: true,
        groups: [
          group(
            'repo-primary',
            'host-a',
            'prod-db',
            ['db-primary', 'db-archive'],
            loc('base.yaml', 4),
          ),
        ],
        declarations: [
          decl('repo-primary', 'host-a', 'prod-db', 'pol-db', 'protected', {
            source: loc('base-policy.yaml', 10),
          }),
        ],
      },
      head: {
        inventoryComplete: true,
        groups: [
          group('repo-primary', 'host-a', 'prod-db-hot', ['db-primary'], loc('head.yaml', 6)),
          group('repo-primary', 'host-a', 'prod-db-cold', ['db-archive'], loc('head.yaml', 12)),
        ],
        declarations: [
          decl('repo-primary', 'host-a', 'prod-db-hot', 'pol-db-hot', 'protected', {
            source: loc('head-policy.yaml', 20),
          }),
          // No declaration for prod-db-cold in a complete inventory -> uncovered.
          // Must not infer coverage from the shared "prod-db" prefix.
        ],
      },
    });

    expect(report.groupAssessments).toHaveLength(1);
    expect(report.groupAssessments[0]).toMatchObject({
      repository: 'repo-primary',
      hostId: 'host-a',
      baseGroupId: 'prod-db',
      status: 'uncovered-split',
      split: true,
      childGroupIds: ['prod-db-cold', 'prod-db-hot'],
      protectedSourceIds: ['db-primary'],
      uncoveredSourceIds: ['db-archive'],
      unknownSourceIds: [],
      missingSourceIds: [],
      evidenceLevel: 'model_inferred',
    });
    expect(report.affectedMembers).toEqual([
      {
        repository: 'repo-primary',
        hostId: 'host-a',
        sourceId: 'db-archive',
        baseGroupId: 'prod-db',
        headGroupId: 'prod-db-cold',
        status: 'uncovered',
        uncertaintyReasons: ['missing-head-retention-declaration'],
        basePolicySources: [loc('base-policy.yaml', 10), loc('base.yaml', 4)],
        headPolicySources: [loc('head.yaml', 12)],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'uncovered-split',
      repository: 'repo-primary',
      hostId: 'host-a',
      baseGroupId: 'prod-db',
      childGroupIds: ['prod-db-cold', 'prod-db-hot'],
      protectedSourceIds: ['db-primary'],
      affectedSourceIds: ['db-archive'],
      missingSourceIds: [],
      evidenceLevel: 'model_inferred',
    });
    expect(report.findings[0]?.summary).toContain('prod-db');
  });

  it('isolates host and repository name collisions for identical group and source names', () => {
    const report = reviewResticRetentionGroupSplits({
      base: {
        inventoryComplete: true,
        groups: [
          group('repo-a', 'host-1', 'shared-group', ['src-1'], loc('base.yaml', 1)),
          group('repo-a', 'host-2', 'shared-group', ['src-1'], loc('base.yaml', 2)),
          group('repo-b', 'host-1', 'shared-group', ['src-1'], loc('base.yaml', 3)),
        ],
        declarations: [
          decl('repo-a', 'host-1', 'shared-group', 'pol-a1', 'protected', {
            source: loc('base-pol.yaml', 1),
          }),
          decl('repo-a', 'host-2', 'shared-group', 'pol-a2', 'protected', {
            source: loc('base-pol.yaml', 2),
          }),
          decl('repo-b', 'host-1', 'shared-group', 'pol-b1', 'protected', {
            source: loc('base-pol.yaml', 3),
          }),
        ],
      },
      head: {
        inventoryComplete: true,
        groups: [
          group('repo-a', 'host-1', 'shared-group', ['src-1'], loc('head.yaml', 1)),
          group('repo-a', 'host-2', 'shared-group', ['src-1'], loc('head.yaml', 2)),
          group('repo-b', 'host-1', 'shared-group', ['src-1'], loc('head.yaml', 3)),
        ],
        declarations: [
          // Only repo-a / host-1 remains protected; collisions must not protect host-2 or repo-b.
          decl('repo-a', 'host-1', 'shared-group', 'pol-a1', 'protected', {
            source: loc('head-pol.yaml', 1),
          }),
          decl('repo-a', 'host-2', 'shared-group', 'pol-a2', 'unprotected', {
            source: loc('head-pol.yaml', 2),
          }),
          decl('repo-b', 'host-1', 'shared-group', 'pol-b1', 'unprotected', {
            source: loc('head-pol.yaml', 3),
          }),
        ],
      },
    });

    const byScope = new Map(
      report.groupAssessments.map((item) => [`${item.repository}:${item.hostId}`, item.status]),
    );
    expect(byScope.get('repo-a:host-1')).toBe('unchanged');
    expect(byScope.get('repo-a:host-2')).toBe('uncovered-split');
    expect(byScope.get('repo-b:host-1')).toBe('uncovered-split');
    expect(report.affectedMembers).toHaveLength(2);
    expect(
      report.affectedMembers.map((item) => `${item.repository}:${item.hostId}:${item.sourceId}`),
    ).toEqual(['repo-a:host-2:src-1', 'repo-b:host-1:src-1']);
  });

  it('reports unchanged grouping without findings', () => {
    const report = reviewResticRetentionGroupSplits({
      base: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'pg', ['pg-1', 'pg-2'])],
        declarations: [decl('repo-1', 'host-a', 'pg', 'pol-1', 'protected')],
      },
      head: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'pg', ['pg-2', 'pg-1'])],
        declarations: [decl('repo-1', 'host-a', 'pg', 'pol-1', 'protected')],
      },
    });

    expect(report.groupAssessments[0]).toMatchObject({
      status: 'unchanged',
      split: false,
      childGroupIds: ['pg'],
      protectedSourceIds: ['pg-1', 'pg-2'],
      uncoveredSourceIds: [],
      unknownSourceIds: [],
      missingSourceIds: [],
      uncertaintyReasons: [],
    });
    expect(report.affectedMembers).toEqual([]);
    expect(report.findings).toEqual([]);
  });

  it('reports missing membership in head as unknown with missing-head-membership', () => {
    const report = reviewResticRetentionGroupSplits({
      base: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'media', ['m-1', 'm-2'], loc('base.yaml', 5))],
        declarations: [
          decl('repo-1', 'host-a', 'media', 'pol-media', 'protected', {
            source: loc('base-pol.yaml', 7),
          }),
        ],
      },
      head: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'media-a', ['m-1'], loc('head.yaml', 9))],
        declarations: [
          decl('repo-1', 'host-a', 'media-a', 'pol-media-a', 'protected', {
            source: loc('head-pol.yaml', 11),
          }),
        ],
      },
    });

    expect(report.groupAssessments[0]).toMatchObject({
      status: 'unknown',
      split: true,
      childGroupIds: ['media-a'],
      protectedSourceIds: ['m-1'],
      uncoveredSourceIds: [],
      unknownSourceIds: ['m-2'],
      missingSourceIds: ['m-2'],
      uncertaintyReasons: ['missing-head-membership'],
    });
    expect(report.affectedMembers).toEqual([
      {
        repository: 'repo-1',
        hostId: 'host-a',
        sourceId: 'm-2',
        baseGroupId: 'media',
        headGroupId: null,
        status: 'unknown',
        uncertaintyReasons: ['missing-head-membership'],
        basePolicySources: [loc('base-pol.yaml', 7), loc('base.yaml', 5)],
        headPolicySources: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(report.findings[0]).toMatchObject({
      kind: 'unknown',
      affectedSourceIds: ['m-2'],
      missingSourceIds: ['m-2'],
    });
  });

  it('reports uncertain filter scope as unknown instead of inferring coverage', () => {
    const report = reviewResticRetentionGroupSplits({
      base: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'svc', ['s-1', 's-2'], loc('base.yaml', 1))],
        declarations: [
          decl('repo-1', 'host-a', 'svc', 'pol-base', 'protected', {
            source: loc('base-pol.yaml', 2),
          }),
        ],
      },
      head: {
        inventoryComplete: true,
        groups: [
          group('repo-1', 'host-a', 'svc-a', ['s-1'], loc('head.yaml', 3)),
          group('repo-1', 'host-a', 'svc-b', ['s-2'], loc('head.yaml', 4)),
        ],
        declarations: [
          decl('repo-1', 'host-a', 'svc-a', 'pol-head-a', 'protected', {
            filterScope: 'resolved',
            source: loc('head-pol.yaml', 5),
          }),
          decl('repo-1', 'host-a', 'svc-b', 'pol-head-b', 'protected', {
            filterScope: 'uncertain',
            source: loc('head-pol.yaml', 6),
          }),
        ],
      },
    });

    expect(report.groupAssessments[0]).toMatchObject({
      status: 'unknown',
      split: true,
      childGroupIds: ['svc-a', 'svc-b'],
      protectedSourceIds: ['s-1'],
      uncoveredSourceIds: [],
      unknownSourceIds: ['s-2'],
      uncertaintyReasons: ['uncertain-head-filter-scope'],
    });
    expect(report.affectedMembers[0]).toMatchObject({
      sourceId: 's-2',
      headGroupId: 'svc-b',
      status: 'unknown',
      uncertaintyReasons: ['uncertain-head-filter-scope'],
      headPolicySources: [loc('head-pol.yaml', 6), loc('head.yaml', 4)],
    });
  });

  it('keeps conflicting declarations unknown and handles incomplete inventories', () => {
    const report = reviewResticRetentionGroupSplits({
      base: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'g1', ['s1'])],
        declarations: [decl('repo-1', 'host-a', 'g1', 'p1', 'protected')],
      },
      head: {
        inventoryComplete: false,
        groups: [group('repo-1', 'host-a', 'g1-new', ['s1'])],
        declarations: [
          decl('repo-1', 'host-a', 'g1-new', 'p1', 'protected', { source: loc('a.yaml', 1) }),
          decl('repo-1', 'host-a', 'g1-new', 'p2', 'unprotected', { source: loc('b.yaml', 2) }),
        ],
      },
    });

    expect(report.groupAssessments[0]).toMatchObject({
      status: 'unknown',
      uncertaintyReasons: ['conflicting-head-retention-declarations', 'incomplete-head-inventory'],
    });
  });

  it('skips findings for groups that were not formerly protected', () => {
    const report = reviewResticRetentionGroupSplits({
      base: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'scratch', ['s1'])],
        declarations: [decl('repo-1', 'host-a', 'scratch', 'p1', 'unprotected')],
      },
      head: {
        inventoryComplete: true,
        groups: [],
        declarations: [],
      },
    });

    expect(report.groupAssessments[0]?.status).toBe('not-protected');
    expect(report.affectedMembers).toEqual([]);
    expect(report.findings).toEqual([]);
  });

  it('rejects malformed, colliding, path-traversal, sparse, and oversized inputs without echoing values', () => {
    expect(() =>
      reviewResticRetentionGroupSplits({
        base: {
          inventoryComplete: true,
          groups: [group('https://secret.example/repo', 'host-a', 'g1', ['s1'])],
          declarations: [],
        },
        head: { inventoryComplete: true, groups: [], declarations: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      reviewResticRetentionGroupSplits({
        base: {
          inventoryComplete: true,
          groups: [group('repo-1', 'host-a', 'g1', ['s1'], loc('../escape.yaml', 1))],
          declarations: [],
        },
        head: { inventoryComplete: true, groups: [], declarations: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    expect(() =>
      reviewResticRetentionGroupSplits({
        base: {
          inventoryComplete: true,
          groups: [
            group('repo-1', 'host-a', 'g1', ['s1']),
            group('repo-1', 'host-a', 'g2', ['s1']),
          ],
          declarations: [],
        },
        head: { inventoryComplete: true, groups: [], declarations: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    const sparseGroups = new Array<ResticSnapshotGroup>(1);
    expect(() =>
      reviewResticRetentionGroupSplits({
        base: { inventoryComplete: true, groups: sparseGroups, declarations: [] },
        head: { inventoryComplete: true, groups: [], declarations: [] },
      }),
    ).toThrow(/^invalid normalized input$/);

    const tooManyGroups = Array.from(
      { length: RESTIC_RETENTION_GROUP_SPLITS_LIMITS.maxGroupsPerInventory + 1 },
      (_, index) => group('repo-1', 'host-a', `g-${index}`, []),
    );
    expect(() =>
      reviewResticRetentionGroupSplits({
        base: { inventoryComplete: true, groups: tooManyGroups, declarations: [] },
        head: { inventoryComplete: true, groups: [], declarations: [] },
      }),
    ).toThrow(/^invalid normalized input$/);
  });

  it('does not mutate caller inputs', () => {
    const baseSourceIds = ['s-2', 's-1'];
    const input: ResticRetentionGroupSplitsInput = {
      base: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'g1', baseSourceIds)],
        declarations: [decl('repo-1', 'host-a', 'g1', 'p1', 'protected')],
      },
      head: {
        inventoryComplete: true,
        groups: [group('repo-1', 'host-a', 'g1', ['s-2', 's-1'])],
        declarations: [decl('repo-1', 'host-a', 'g1', 'p1', 'protected')],
      },
    };
    const snapshot = JSON.stringify(input);
    reviewResticRetentionGroupSplits(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
