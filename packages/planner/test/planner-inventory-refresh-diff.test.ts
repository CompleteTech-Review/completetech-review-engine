import { describe, expect, it } from 'vitest';
import { comparePlannerInventoryRefresh } from '../src/planner-inventory-refresh-diff.js';
import type { ApprovedObject } from '../src/plan-object-diff.js';
import type {
  RepositoryInventoryPage,
  RepositoryInventorySource,
} from '../src/repository-inventory-reader.js';

const repository = 'repo-1';
const approved: readonly ApprovedObject[] = [
  { key: 'issue:create', digest: 'v1' },
  { key: 'issue:delete', digest: 'v1' },
  { key: 'issue:digest', digest: 'v2' },
  { key: 'issue:replace', digest: 'v3' },
  { key: 'issue:stable', digest: 'v4' },
];

type State = Readonly<{
  objects: readonly Readonly<{ key: `issue:${string}`; digest: string; id: string }>[];
  issueTypes?: readonly Readonly<{ id: string; name: string }>[];
  mismatch?: boolean;
  incomplete?: boolean;
}>;

function page<T>(
  repo: string,
  nodes: readonly T[],
  more = false,
  cursor: string | null = more ? 'next' : null,
): RepositoryInventoryPage<T> {
  return { repository: repo, nodes, hasNextPage: more, endCursor: cursor };
}

function sourceFor(states: readonly State[]): RepositoryInventorySource {
  let readNumber = 0;
  let activeState = states[0]!;
  return {
    async readLabels() {
      activeState = states[readNumber] ?? activeState;
      readNumber += 1;
      const state = activeState;
      return page(state.mismatch ? 'repo-other' : repository, []);
    },
    async readIssues(_repo, after) {
      const state = activeState;
      const matchingPage = after ? state.objects.slice(2) : state.objects.slice(0, 2);
      return page(
        state.mismatch ? 'repo-other' : repository,
        matchingPage,
        !after && matchingPage.length > 0 && state.objects.length > 2,
      );
    },
    async readMilestones() {
      const state = activeState;
      return page(state.mismatch ? 'repo-other' : repository, []);
    },
    async readIssueTypes() {
      const state = activeState;
      return page(state.mismatch ? 'repo-other' : repository, state.issueTypes ?? []);
    },
  };
}

const first: State = {
  objects: [
    { key: 'issue:delete', digest: 'v1', id: 'delete-id' },
    { key: 'issue:digest', digest: 'old', id: 'digest-id' },
    { key: 'issue:replace', digest: 'v3', id: 'replace-old' },
    { key: 'issue:stable', digest: 'v4', id: 'stable-id' },
    { key: 'issue:unrelated', digest: 'x', id: 'unrelated-id' },
  ],
  issueTypes: [{ id: 'type-bug', name: 'Bug' }],
};

const second: State = {
  objects: [
    { key: 'issue:stable', digest: 'v4', id: 'stable-id' },
    { key: 'issue:unrelated', digest: 'x', id: 'unrelated-id' },
    { key: 'issue:replace', digest: 'v3', id: 'replace-new' },
    { key: 'issue:digest', digest: 'v2', id: 'digest-id' },
    { key: 'issue:create', digest: 'v1', id: 'created-id' },
    { key: 'issue:unrelated-new', digest: 'x', id: 'unrelated-new-id' },
  ],
  issueTypes: [{ id: 'type-task', name: 'Task' }],
};

describe('comparePlannerInventoryRefresh', () => {
  it('reports concurrent operation changes in approved order and ignores page order and unrelated additions', async () => {
    const result = await comparePlannerInventoryRefresh(
      sourceFor([first, second]),
      repository,
      approved,
    );
    expect(result.before.map(({ key }) => key)).toEqual(approved.map(({ key }) => key));
    expect(result.after.map(({ key }) => key)).toEqual(approved.map(({ key }) => key));
    expect(result.changes).toEqual([
      {
        key: 'issue:create',
        before: { ...approved[0], action: 'create' },
        after: { ...approved[0], action: 'no_op', id: 'created-id' },
      },
      {
        key: 'issue:delete',
        before: { ...approved[1], action: 'no_op', id: 'delete-id' },
        after: { ...approved[1], action: 'create' },
      },
      {
        key: 'issue:digest',
        before: { ...approved[2], action: 'update', id: 'digest-id' },
        after: { ...approved[2], action: 'no_op', id: 'digest-id' },
      },
      {
        key: 'issue:replace',
        before: { ...approved[3], action: 'no_op', id: 'replace-old' },
        after: { ...approved[3], action: 'no_op', id: 'replace-new' },
      },
    ]);
    expect(result.referenceIssueTypes).toEqual({
      before: [{ id: 'type-bug', name: 'Bug' }],
      after: [{ id: 'type-task', name: 'Task' }],
    });
  });

  it('rejects a mismatched repository on the second read without returning a preview', async () => {
    await expect(
      comparePlannerInventoryRefresh(
        sourceFor([first, { ...second, mismatch: true }]),
        repository,
        approved,
      ),
    ).rejects.toThrow('mismatched repository');
  });

  it('rejects an incomplete second read without returning the first preview', async () => {
    const broken = sourceFor([first, { ...second, incomplete: true }]);
    const original = broken.readIssues;
    let issueRead = 0;
    const incompleteSecond: RepositoryInventorySource = {
      ...broken,
      async readIssues(repo, after, signal) {
        if (!after) issueRead += 1;
        if (issueRead === 2) return page(repo, [], true, after ? `${after}-next` : 'last');
        return original(repo, after, signal);
      },
    };
    await expect(
      comparePlannerInventoryRefresh(incompleteSecond, repository, approved, { maxPages: 2 }),
    ).rejects.toThrow('pagination exceeded its page bound');
  });
});
