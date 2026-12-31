import { describe, expect, it } from 'vitest';
import {
  RESTIC_FILTER_GROUP_ALIGNMENT_VERSION,
  reviewResticFilterGroupAlignment,
  type ResticFilterGroupAlignmentInput,
  type ResticFilterGroupPolicy,
} from '../src/restic-filter-group-alignment.js';

const source = { file: 'backup/policy.yaml', line: 4 };
const member = (snapshotId: string, overrides: Record<string, unknown> = {}) => ({
  repository: 'repo-a',
  policyId: 'keep-daily',
  revision: 'rev-1',
  groupId: 'group-a',
  snapshotId,
  host: 'host-a',
  path: '/srv/data',
  tags: ['daily', 'db'],
  ...overrides,
});
const policy = (overrides: Partial<ResticFilterGroupPolicy> = {}): ResticFilterGroupPolicy => ({
  repository: 'repo-a',
  policyId: 'keep-daily',
  revision: 'rev-1',
  groupId: 'group-a',
  retentionCount: 2,
  filters: { host: { values: ['host-a'], semantics: 'any-exact' } },
  source,
  ...overrides,
});
const run = (input: ResticFilterGroupAlignmentInput) => reviewResticFilterGroupAlignment(input);

describe('reviewResticFilterGroupAlignment', () => {
  it('joins host, path, and tag filters as an intersection within fixed repository and revision', () => {
    const report = run({
      inventoryComplete: true,
      membershipResolved: true,
      policies: [
        policy({
          filters: {
            host: { values: ['host-a'], semantics: 'any-exact' },
            path: { values: ['/srv/data'], semantics: 'any-exact' },
            tags: { values: ['daily', 'db'], semantics: 'all-exact' },
          },
        }),
      ],
      members: [member('s1'), member('s2'), member('s3', { tags: ['daily'] })],
    });
    expect(report.checkerVersion).toBe(RESTIC_FILTER_GROUP_ALIGNMENT_VERSION);
    expect(report.assessments[0]).toMatchObject({
      status: 'aligned',
      groupMemberCount: 3,
      eligibleCount: 2,
    });
    expect(
      run({
        inventoryComplete: true,
        membershipResolved: true,
        policies: [policy()],
        members: [member('s1'), member('s2')],
      }),
    ).toEqual(
      run({
        inventoryComplete: true,
        membershipResolved: true,
        policies: [policy()],
        members: [member('s2'), member('s1')],
      }),
    );
  });

  it('shows that a host rename filters every member despite a sufficient keep count', () => {
    const report = run({
      inventoryComplete: true,
      membershipResolved: true,
      policies: [policy({ filters: { host: { values: ['old-host'], semantics: 'any-exact' } } })],
      members: [member('s1'), member('s2')],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'filtered-empty',
      groupMemberCount: 2,
      eligibleCount: 0,
      retentionCount: 2,
    });
    expect(report.findings[0]?.kind).toBe('filtered-empty');
  });

  it('distinguishes an empty inventory from unresolved group membership', () => {
    const base = { policies: [policy()], members: [] };
    expect(
      run({ ...base, inventoryComplete: true, membershipResolved: true }).assessments[0]?.status,
    ).toBe('empty-inventory');
    expect(
      run({ ...base, inventoryComplete: true, membershipResolved: false }).assessments[0]?.status,
    ).toBe('unresolved-membership');
  });

  it('does not infer counts or IDs from unresolved membership', () => {
    for (const members of [[], [member('s1'), member('s2', { host: 'host-b' })]]) {
      const report = run({
        inventoryComplete: true,
        membershipResolved: false,
        policies: [policy()],
        members,
      });
      expect(report.assessments[0]).toMatchObject({
        status: 'unresolved-membership',
        groupMemberCount: null,
        eligibleCount: null,
        eligibleSnapshotIds: null,
        uncertaintyReasons: ['unresolved-membership'],
      });
      expect(report.findings).toEqual([]);
    }
    const combined = run({
      inventoryComplete: false,
      membershipResolved: false,
      policies: [policy({ filters: { host: { values: ['host-a'], semantics: 'unknown' } } })],
      members: [member('s1')],
    });
    expect(combined.assessments[0]).toMatchObject({
      status: 'unresolved-membership',
      groupMemberCount: null,
      eligibleCount: null,
      eligibleSnapshotIds: null,
      uncertaintyReasons: [
        'incomplete-inventory',
        'unknown-filter-semantics',
        'unresolved-membership',
      ],
    });
  });

  it('reports a group with one eligible snapshot against a sufficient retention count', () => {
    const report = run({
      inventoryComplete: true,
      membershipResolved: true,
      policies: [policy()],
      members: [member('s1'), member('s2', { host: 'host-b' })],
    });
    expect(report.assessments[0]).toMatchObject({
      status: 'partial',
      groupMemberCount: 2,
      eligibleCount: 1,
      retentionCount: 2,
    });
  });

  it('keeps membership and duplicate identities isolated by policy revision', () => {
    const report = run({
      inventoryComplete: true,
      membershipResolved: true,
      policies: [policy(), policy({ revision: 'rev-2' })],
      members: [member('same-id'), member('same-id', { revision: 'rev-2', host: 'host-b' })],
    });
    expect(
      report.assessments.map(({ revision, status, groupMemberCount, eligibleCount }) => [
        revision,
        status,
        groupMemberCount,
        eligibleCount,
      ]),
    ).toEqual([
      ['rev-1', 'partial', 1, 1],
      ['rev-2', 'filtered-empty', 1, 0],
    ]);
  });

  it('applies tag changes, isolates repositories, and rejects unknown matching semantics as unknown', () => {
    const report = run({
      inventoryComplete: true,
      membershipResolved: true,
      policies: [
        policy({ filters: { tags: { values: ['current'], semantics: 'any-exact' } } }),
        policy({ repository: 'repo-b' }),
        policy({
          policyId: 'unknown-semantics',
          filters: { tags: { values: ['daily'], semantics: 'unknown' } },
        }),
      ],
      members: [
        member('s1', { tags: ['old'] }),
        member('s2', { repository: 'repo-b', groupId: 'other' }),
      ],
    });
    expect(report.assessments.map((item) => [item.repository, item.status])).toEqual([
      ['repo-a', 'filtered-empty'],
      ['repo-a', 'unknown'],
      ['repo-b', 'empty-inventory'],
    ]);
    expect(report.assessments[1]).toMatchObject({
      eligibleCount: null,
      eligibleSnapshotIds: null,
    });
    expect(report.findings.find((item) => item.kind === 'unknown')?.eligibleCount).toBeNull();
  });

  it('rejects duplicate pinned policy identities and oversized or malformed inputs generically', () => {
    const input = {
      inventoryComplete: true,
      membershipResolved: true,
      policies: [policy(), policy()],
      members: [],
    } as ResticFilterGroupAlignmentInput;
    expect(() => run(input)).toThrow(/^invalid normalized input$/);
  });
});
