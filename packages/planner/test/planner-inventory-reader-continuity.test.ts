import { describe, expect, it } from 'vitest';
import { planObjectDiff, type ApprovedObject } from '../src/plan-object-diff.js';
import {
  readRepositoryInventory,
  type RepositoryInventoryPage,
  type RepositoryInventorySource,
} from '../src/repository-inventory-reader.js';
import type { InventoryObject } from '../src/plan-object-diff.js';

const repository = 'repo-1';
const approved: readonly ApprovedObject[] = [
  { key: 'label:priority', digest: 'new-label' },
  { key: 'issue:one', digest: 'same-issue' },
  { key: 'milestone:release', digest: 'new-milestone' },
];
type MutableSource = {
  -readonly [Key in keyof RepositoryInventorySource]: RepositoryInventorySource[Key];
} & { generation: string; receiverTag: string };

function page<T>(nodes: readonly T[], hasNextPage = false): RepositoryInventoryPage<T> {
  return {
    repository,
    nodes,
    hasNextPage,
    endCursor: hasNextPage ? 'next' : null,
  };
}

function readerSet(generation: string, onFirstPage?: () => void): MutableSource {
  const receiverTag = 'bound-source';
  const row = (kind: 'label' | 'issue' | 'milestone', digest: string) => ({
    key: `${kind}:${generation}` as InventoryObject['key'],
    digest,
    id: `${generation}-${kind}`,
  });
  return {
    generation,
    receiverTag,
    async readLabels(_repository, after, signal) {
      expect((this as unknown as MutableSource).receiverTag).toBe(receiverTag);
      if (signal) expect(signal.aborted).toBe(false);
      if (!after) {
        onFirstPage?.();
        return page([row('label', generation === 'first' ? 'old-label' : 'new-label')], true);
      }
      return page([]);
    },
    async readIssues(_repository, after, signal) {
      expect((this as unknown as MutableSource).receiverTag).toBe(receiverTag);
      if (signal) expect(signal.aborted).toBe(false);
      if (!after) return page([row('issue', 'same-issue')], true);
      return page([]);
    },
    async readMilestones(_repository, after, signal) {
      expect((this as unknown as MutableSource).receiverTag).toBe(receiverTag);
      if (signal) expect(signal.aborted).toBe(false);
      if (!after)
        return page(
          [row('milestone', generation === 'first' ? 'old-milestone' : 'new-milestone')],
          true,
        );
      return page([]);
    },
    async readIssueTypes(_repository, after, signal) {
      expect((this as unknown as MutableSource).receiverTag).toBe(receiverTag);
      if (signal) expect(signal.aborted).toBe(false);
      return page(after ? [] : [{ id: `${generation}-type`, name: generation }], !after);
    },
  };
}

describe('repository inventory reader method continuity', () => {
  it('keeps each overlapping read on its captured reader set across refreshes', async () => {
    let firstPageStarted!: () => void;
    const firstPageStartedGate = new Promise<void>((resolve) => {
      firstPageStarted = resolve;
    });
    const source = readerSet('first', () => {
      firstPageStarted();
    });
    const firstSignal = new AbortController();
    const firstRead = readRepositoryInventory(source, repository, { signal: firstSignal.signal });
    await firstPageStartedGate;

    const refreshed = readerSet('second');
    source.readLabels = refreshed.readLabels;
    source.readIssues = refreshed.readIssues;
    source.readMilestones = refreshed.readMilestones;
    source.readIssueTypes = refreshed.readIssueTypes;
    const secondSignal = new AbortController();
    const secondRead = readRepositoryInventory(source, repository, { signal: secondSignal.signal });
    const [first, second] = await Promise.all([firstRead, secondRead]);
    expect(first.issueTypes).toEqual([{ id: 'first-type', name: 'first' }]);
    expect(first.objects.map(({ key }) => key)).toEqual([
      'label:first',
      'issue:first',
      'milestone:first',
    ]);
    expect(second.issueTypes).toEqual([{ id: 'second-type', name: 'second' }]);
    expect(second.objects.map(({ key }) => key)).toEqual([
      'label:second',
      'issue:second',
      'milestone:second',
    ]);

    const approvedForFirst: readonly ApprovedObject[] = [
      { key: 'label:first', digest: 'new-label' },
      { key: 'issue:first', digest: 'same-issue' },
      { key: 'milestone:first', digest: 'new-milestone' },
    ];
    expect(planObjectDiff(repository, approvedForFirst, first)).toEqual([
      { ...approvedForFirst[0], action: 'update', id: 'first-label' },
      { ...approvedForFirst[1], action: 'no_op', id: 'first-issue' },
      { ...approvedForFirst[2], action: 'update', id: 'first-milestone' },
    ]);
    expect(planObjectDiff(repository, approved, second)).toEqual([
      { ...approved[0], action: 'create' },
      { ...approved[1], action: 'create' },
      { ...approved[2], action: 'create' },
    ]);
  });
});
