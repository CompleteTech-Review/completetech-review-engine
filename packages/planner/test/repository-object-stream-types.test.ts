import { describe, expect, it } from 'vitest';
import {
  planObjectDiff,
  type ApprovedObject,
  type InventoryObject,
} from '../src/plan-object-diff.js';
import {
  readRepositoryInventory,
  type RepositoryInventoryPage,
  type RepositoryInventorySource,
} from '../src/repository-inventory-reader.js';

const repo = 'repo-1';

function page<T>(
  repository: string,
  nodes: readonly T[],
  hasNextPage = false,
  endCursor: string | null = null,
): RepositoryInventoryPage<T> {
  return { repository, nodes, hasNextPage, endCursor };
}

function validSource(): RepositoryInventorySource {
  return {
    async readLabels(_repository, after) {
      if (!after) {
        return page(repo, [{ key: 'label:bug', digest: 'l-1', id: 'lbl-1' }], true, 'lbl-cursor-1');
      }
      return page(repo, [{ key: 'label:feature', digest: 'l-2', id: 'lbl-2' }]);
    },
    async readIssues(_repository, after) {
      if (!after) {
        return page(
          repo,
          [{ key: 'issue:101', digest: 'i-1', id: 'iss-101' }],
          true,
          'iss-cursor-1',
        );
      }
      return page(repo, [{ key: 'issue:102', digest: 'i-2', id: 'iss-102' }]);
    },
    async readMilestones(_repository, after) {
      if (!after) {
        return page(
          repo,
          [{ key: 'milestone:m1', digest: 'm-1', id: 'ms-1' }],
          true,
          'ms-cursor-1',
        );
      }
      return page(repo, [{ key: 'milestone:m2', digest: 'm-2', id: 'ms-2' }]);
    },
    async readIssueTypes(_repository, after) {
      if (!after) {
        return page(repo, [{ id: 'type-1', name: 'Bug' }], true, 'type-cursor-1');
      }
      return page(repo, [{ id: 'type-2', name: 'Task' }]);
    },
  };
}

describe('repository object stream type validation', () => {
  it('rejects a milestone returned by readIssues before fetching the next page', async () => {
    let issueCalls = 0;
    const source: RepositoryInventorySource = {
      ...validSource(),
      async readIssues(_repository, after) {
        issueCalls += 1;
        if (!after) {
          return page(
            repo,
            [{ key: 'milestone:wrong', digest: 'm-wrong', id: 'ms-wrong' }],
            true,
            'iss-cursor-1',
          );
        }
        return page(repo, []);
      },
    };

    await expect(readRepositoryInventory(source, repo)).rejects.toThrow(
      'invalid repository inventory object',
    );
    expect(issueCalls).toBe(1);
  });

  it('rejects swapped label and issue streams', async () => {
    const base = validSource();
    const swapped: RepositoryInventorySource = {
      ...base,
      readLabels: base.readIssues,
      readIssues: base.readLabels,
    };

    await expect(readRepositoryInventory(swapped, repo)).rejects.toThrow(
      'invalid repository inventory object',
    );
  });

  it('rejects a label returned by readMilestones', async () => {
    const source: RepositoryInventorySource = {
      ...validSource(),
      async readMilestones() {
        return page(repo, [{ key: 'label:wrong', digest: 'l-wrong', id: 'lbl-wrong' }]);
      },
    };

    await expect(readRepositoryInventory(source, repo)).rejects.toThrow(
      'invalid repository inventory object',
    );
  });

  it('retains detached scalar values when a source reuses and mutates page objects', async () => {
    const sharedNode = { key: 'label:first' as InventoryObject['key'], digest: 'd-1', id: 'id-1' };
    const sharedNodes = [sharedNode];
    const sharedPage = {
      repository: repo,
      nodes: sharedNodes,
      hasNextPage: true,
      endCursor: 'c-1' as string | null,
    };
    const sharedTypeNode = { id: 'type-1', name: 'Bug' };
    const sharedTypeNodes = [sharedTypeNode];
    const sharedTypePage = {
      repository: repo,
      nodes: sharedTypeNodes,
      hasNextPage: true,
      endCursor: 'tc-1' as string | null,
    };

    const source: RepositoryInventorySource = {
      ...validSource(),
      async readLabels(_repository, after) {
        if (!after) {
          return sharedPage;
        }
        sharedNode.key = 'label:second';
        sharedNode.digest = 'd-2';
        sharedNode.id = 'id-2';
        sharedPage.hasNextPage = false;
        sharedPage.endCursor = null;
        return sharedPage;
      },
      async readIssueTypes(_repository, after) {
        if (!after) {
          return sharedTypePage;
        }
        sharedTypeNode.id = 'type-2';
        sharedTypeNode.name = 'Task';
        sharedTypePage.hasNextPage = false;
        sharedTypePage.endCursor = null;
        return sharedTypePage;
      },
    };

    const result = await readRepositoryInventory(source, repo);
    expect(result.objects.slice(0, 2)).toEqual([
      { key: 'label:first', digest: 'd-1', id: 'id-1' },
      { key: 'label:second', digest: 'd-2', id: 'id-2' },
    ]);
    expect(result.issueTypes).toEqual([
      { id: 'type-1', name: 'Bug' },
      { id: 'type-2', name: 'Task' },
    ]);

    // Mutating the source objects after readRepositoryInventory resolves must not affect the result.
    sharedNode.digest = 'mutated';
    sharedTypeNode.name = 'Mutated';
    expect(result.objects[1]?.digest).toBe('d-2');
    expect(result.issueTypes[1]?.name).toBe('Task');
  });

  it('rejects duplicate IDs across streams', async () => {
    const source: RepositoryInventorySource = {
      ...validSource(),
      async readMilestones() {
        return page(repo, [{ key: 'milestone:m1', digest: 'm-1', id: 'iss-101' }]);
      },
    };

    await expect(readRepositoryInventory(source, repo)).rejects.toThrow(
      'duplicate inventory identity',
    );
  });

  it('rejects malformed or duplicate issue types independently of object streams', async () => {
    const duplicateTypeSource: RepositoryInventorySource = {
      ...validSource(),
      async readIssueTypes() {
        return page(repo, [
          { id: 'type-1', name: 'Bug' },
          { id: 'type-1', name: 'Defect' },
        ]);
      },
    };
    await expect(readRepositoryInventory(duplicateTypeSource, repo)).rejects.toThrow(
      'ambiguous issue type identity',
    );

    let typeCalls = 0;
    const invalidTypeSource: RepositoryInventorySource = {
      ...validSource(),
      async readIssueTypes(_repository, after) {
        typeCalls += 1;
        if (!after) {
          return page(repo, [{ id: 'type-1', name: '  ' }], true, 'type-cursor-1');
        }
        return page(repo, []);
      },
    };
    await expect(readRepositoryInventory(invalidTypeSource, repo)).rejects.toThrow(
      'invalid issue type reference',
    );
    expect(typeCalls).toBe(1);
  });

  it('accepts a well-formed multi-page inventory and preserves remote IDs in planObjectDiff', async () => {
    const result = await readRepositoryInventory(validSource(), repo);
    expect(result).toEqual({
      repository: repo,
      complete: true,
      objects: [
        { key: 'label:bug', digest: 'l-1', id: 'lbl-1' },
        { key: 'label:feature', digest: 'l-2', id: 'lbl-2' },
        { key: 'issue:101', digest: 'i-1', id: 'iss-101' },
        { key: 'issue:102', digest: 'i-2', id: 'iss-102' },
        { key: 'milestone:m1', digest: 'm-1', id: 'ms-1' },
        { key: 'milestone:m2', digest: 'm-2', id: 'ms-2' },
      ],
      issueTypes: [
        { id: 'type-1', name: 'Bug' },
        { id: 'type-2', name: 'Task' },
      ],
    });

    const approved: readonly ApprovedObject[] = [
      { key: 'label:bug', digest: 'l-1' },
      { key: 'label:feature', digest: 'l-2' },
      { key: 'milestone:m1', digest: 'm-1' },
      { key: 'milestone:m2', digest: 'm-2' },
      { key: 'issue:101', digest: 'i-1' },
      { key: 'issue:102', digest: 'i-2-updated' },
      { key: 'issue:103', digest: 'i-3' },
    ];

    expect(planObjectDiff(repo, approved, result)).toEqual([
      { key: 'label:bug', digest: 'l-1', action: 'no_op', id: 'lbl-1' },
      { key: 'label:feature', digest: 'l-2', action: 'no_op', id: 'lbl-2' },
      { key: 'milestone:m1', digest: 'm-1', action: 'no_op', id: 'ms-1' },
      { key: 'milestone:m2', digest: 'm-2', action: 'no_op', id: 'ms-2' },
      { key: 'issue:101', digest: 'i-1', action: 'no_op', id: 'iss-101' },
      { key: 'issue:102', digest: 'i-2-updated', action: 'update', id: 'iss-102' },
      { key: 'issue:103', digest: 'i-3', action: 'create' },
    ]);
  });
});
