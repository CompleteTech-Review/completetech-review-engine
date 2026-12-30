import { describe, expect, it } from 'vitest';
import { planObjectDiff, type ApprovedObject } from '../src/plan-object-diff.js';
import {
  readRepositoryInventory,
  type RepositoryInventoryPage,
  type RepositoryInventorySource,
} from '../src/repository-inventory-reader.js';

const repo = 'repo-1';
const approved: readonly ApprovedObject[] = [
  { key: 'label:priority', digest: 'label-v2' },
  { key: 'milestone:m1', digest: 'milestone-v1' },
  { key: 'issue:one', digest: 'issue-v1' },
  { key: 'issue:two', digest: 'issue-v2' },
  { key: 'issue:three', digest: 'issue-v3' },
];

function page<T>(
  repository: string,
  nodes: readonly T[],
  hasNextPage = false,
  endCursor: string | null = null,
): RepositoryInventoryPage<T> {
  return { repository, nodes, hasNextPage, endCursor };
}

function localSource(complete = false): RepositoryInventorySource {
  return {
    async readLabels(_repository, after) {
      if (!after)
        return page(
          repo,
          [{ key: 'label:priority', digest: 'label-v2', id: 'label-id' }],
          true,
          'labels-2',
        );
      return page(repo, []);
    },
    async readIssues(_repository, after) {
      if (!after)
        return page(
          repo,
          [{ key: 'issue:one', digest: 'issue-v1', id: 'issue-one-id' }],
          true,
          'issues-2',
        );
      return page(repo, [
        {
          key: 'issue:two' as const,
          digest: complete ? 'issue-v2' : 'issue-v1',
          id: 'issue-two-id',
        },
        ...(complete
          ? [{ key: 'issue:three' as const, digest: 'issue-v3', id: 'issue-three-id' }]
          : []),
      ]);
    },
    async readMilestones() {
      return page(repo, [{ key: 'milestone:m1', digest: 'milestone-v1', id: 'milestone-id' }]);
    },
    async readIssueTypes() {
      return page(repo, [{ id: 'type-bug', name: 'Bug' }]);
    },
  };
}

describe('repository inventory reader', () => {
  it('collects multiple pages and keeps issue types separate from diffable objects', async () => {
    const result = await readRepositoryInventory(localSource(), repo);
    expect(result).toEqual({
      repository: repo,
      complete: true,
      objects: [
        { key: 'label:priority', digest: 'label-v2', id: 'label-id' },
        { key: 'issue:one', digest: 'issue-v1', id: 'issue-one-id' },
        { key: 'issue:two', digest: 'issue-v1', id: 'issue-two-id' },
        { key: 'milestone:m1', digest: 'milestone-v1', id: 'milestone-id' },
      ],
      issueTypes: [{ id: 'type-bug', name: 'Bug' }],
    });
    expect(planObjectDiff(repo, approved, result)).toEqual([
      { ...approved[0], action: 'no_op', id: 'label-id' },
      { ...approved[1], action: 'no_op', id: 'milestone-id' },
      { ...approved[2], action: 'no_op', id: 'issue-one-id' },
      { ...approved[3], action: 'update', id: 'issue-two-id' },
      { ...approved[4], action: 'create' },
    ]);
  });

  it('handles empty streams and produces stable no-op IDs on a second read', async () => {
    const empty: RepositoryInventorySource = {
      async readLabels() {
        return page(repo, []);
      },
      async readIssues() {
        return page(repo, []);
      },
      async readMilestones() {
        return page(repo, []);
      },
      async readIssueTypes() {
        return page(repo, []);
      },
    };
    expect(await readRepositoryInventory(empty, repo)).toEqual({
      repository: repo,
      complete: true,
      objects: [],
      issueTypes: [],
    });

    const first = await readRepositoryInventory(localSource(), repo);
    const second = await readRepositoryInventory(localSource(true), repo);
    const firstDiff = planObjectDiff(repo, approved, first);
    expect(planObjectDiff(repo, approved, second)).toEqual([
      { ...approved[0], action: 'no_op', id: 'label-id' },
      { ...approved[1], action: 'no_op', id: 'milestone-id' },
      { ...approved[2], action: 'no_op', id: 'issue-one-id' },
      { ...approved[3], action: 'no_op', id: 'issue-two-id' },
      { ...approved[4], action: 'no_op', id: 'issue-three-id' },
    ]);
    expect(firstDiff).toContainEqual({ ...approved[4], action: 'create' });
    expect(firstDiff).toContainEqual({ ...approved[3], action: 'update', id: 'issue-two-id' });
    expect(firstDiff[0]).toEqual({ ...approved[0], action: 'no_op', id: 'label-id' });
  });

  it('rejects mismatched page repository identity and incomplete or repeated pagination', async () => {
    const mismatch: RepositoryInventorySource = {
      ...localSource(),
      async readIssues() {
        return page('repo-other', []);
      },
    };
    await expect(readRepositoryInventory(mismatch, repo)).rejects.toThrow('mismatched repository');

    const repeated: RepositoryInventorySource = {
      ...localSource(),
      async readLabels(_repository, after) {
        return page(repo, [], true, after ?? 'same');
      },
    };
    await expect(readRepositoryInventory(repeated, repo)).rejects.toThrow('repeated or missing');

    const endless: RepositoryInventorySource = {
      ...localSource(),
      async readMilestones(_repository, after) {
        return page(repo, [], true, after ? `${after}-next` : 'first');
      },
    };
    await expect(readRepositoryInventory(endless, repo, { maxPages: 2 })).rejects.toThrow(
      'page bound',
    );
  });

  it('rejects ambiguous keys, IDs and issue type identities without returning a snapshot', async () => {
    const duplicateKey: RepositoryInventorySource = {
      ...localSource(),
      async readLabels() {
        return page(repo, [
          { key: 'label:priority', digest: 'a', id: '1' },
          { key: 'label:priority', digest: 'b', id: '2' },
        ]);
      },
    };
    await expect(readRepositoryInventory(duplicateKey, repo)).rejects.toThrow(
      'duplicate inventory key',
    );

    const duplicateId: RepositoryInventorySource = {
      ...localSource(),
      async readMilestones() {
        return page(repo, [{ key: 'milestone:m1', digest: 'v1', id: 'label-id' }]);
      },
    };
    await expect(readRepositoryInventory(duplicateId, repo)).rejects.toThrow(
      'duplicate inventory identity',
    );

    const duplicateType: RepositoryInventorySource = {
      ...localSource(),
      async readIssueTypes() {
        return page(repo, [
          { id: 'type-bug', name: 'Bug' },
          { id: 'type-bug', name: 'Defect' },
        ]);
      },
    };
    await expect(readRepositoryInventory(duplicateType, repo)).rejects.toThrow(
      'ambiguous issue type',
    );
  });

  it('honors cancellation before and during source reads', async () => {
    const before = new AbortController();
    before.abort(new Error('stopped'));
    await expect(
      readRepositoryInventory(localSource(), repo, { signal: before.signal }),
    ).rejects.toThrow('stopped');

    const during = new AbortController();
    const source: RepositoryInventorySource = {
      ...localSource(),
      async readLabels() {
        during.abort(new Error('cancelled in source'));
        return page(repo, []);
      },
    };
    await expect(readRepositoryInventory(source, repo, { signal: during.signal })).rejects.toThrow(
      'cancelled in source',
    );
  });
});
