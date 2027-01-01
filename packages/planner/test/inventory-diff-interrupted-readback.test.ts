import { describe, expect, it } from 'vitest';
import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from '../src/partial-write-receipt.js';
import { planObjectDiff, type InventoryObject, type ObjectKey } from '../src/plan-object-diff.js';
import { projectPlannerPartialStatus } from '../src/planner-partial-status.js';
import {
  readRepositoryInventory,
  type RepositoryInventoryPage,
  type RepositoryInventorySource,
} from '../src/repository-inventory-reader.js';
import { renderVerifiedReceiptComment } from '../src/verified-receipt-comment.js';

const repository = 'acme/widgets';
const binding: ReceiptBinding = {
  repository,
  session: 'session-845',
  version: 3,
  digest: 'draft-v3',
};
const foreignBinding: ReceiptBinding = {
  ...binding,
  session: 'session-foreign',
};
const changedDigestBinding: ReceiptBinding = {
  ...binding,
  digest: 'draft-v3-changed',
};

const approved = [
  { key: 'issue:bootstrap', digest: 'issue-v2' },
  { key: 'label:ready', digest: 'label-v2' },
  { key: 'milestone:m4', digest: 'milestone-v1' },
] as const;

const approvedCounts = {
  issue: 1,
  label: 1,
  milestone: 1,
  sub_issue: 0,
  blocked_by: 0,
};
const issueNumbers = [{ key: 'issue:bootstrap' as ObjectKey, number: 401 }];
const projectUrl = 'https://github.com/acme/projects/42';
const firstViewUrl = 'https://github.com/acme/projects/42/views/1';

function createPagedSource(state: {
  labels: readonly InventoryObject[];
  issues: readonly InventoryObject[];
  milestones: readonly InventoryObject[];
}): RepositoryInventorySource {
  const servePages = (
    repo: string,
    after: string | null,
    items: readonly InventoryObject[],
    pageSize: number,
  ): Promise<RepositoryInventoryPage<InventoryObject>> => {
    const start = after === null ? 0 : Number(after);
    const slice = items.slice(start, start + pageSize);
    const next = start + pageSize;
    const hasNextPage = next < items.length;
    return Promise.resolve({
      repository: repo,
      nodes: slice,
      hasNextPage,
      endCursor: hasNextPage ? String(next) : null,
    });
  };

  return {
    readLabels: (repo, after) => servePages(repo, after, state.labels, 1),
    readIssues: (repo, after) => servePages(repo, after, state.issues, 1),
    readMilestones: (repo, after) => servePages(repo, after, state.milestones, 1),
    readIssueTypes: (repo) =>
      Promise.resolve({
        repository: repo,
        nodes: [{ id: 'type-task', name: 'Task' }],
        hasNextPage: false,
        endCursor: null,
      }),
  };
}

describe('interrupted inventory diff and readback receipt', () => {
  it('keeps the original receipt pending across an inventory refresh and retains original action counts', async () => {
    const state: {
      labels: InventoryObject[];
      issues: InventoryObject[];
      milestones: InventoryObject[];
    } = {
      labels: [
        { key: 'label:ready', id: 'label-14', digest: 'label-v1' },
        { key: 'label:unrelated', id: 'label-99', digest: 'label-u1' },
      ],
      issues: [],
      milestones: [{ key: 'milestone:m4', id: 'milestone-3', digest: 'milestone-v1' }],
    };
    const source = createPagedSource(state);

    // 1. Read the initial paged inventory and diff against the approved roster.
    const initialInventory = await readRepositoryInventory(source, repository);
    expect(initialInventory.complete).toBe(true);
    expect(initialInventory.issueTypes).toEqual([{ id: 'type-task', name: 'Task' }]);
    const initialPlan = planObjectDiff(repository, approved, initialInventory);
    expect(initialPlan).toEqual([
      { key: 'issue:bootstrap', digest: 'issue-v2', action: 'create' },
      { key: 'label:ready', digest: 'label-v2', action: 'update', id: 'label-14' },
      { key: 'milestone:m4', digest: 'milestone-v1', action: 'no_op', id: 'milestone-3' },
    ]);

    // 2. Pause after the issue create begins, before any readback arrives.
    const pausedEvidence: ReceiptEvidence[] = [
      { binding, key: 'issue:bootstrap', type: 'begin_write', atMs: 1000 },
    ];
    const pausedReceipt = projectPartialWriteReceipt(binding, initialPlan, pausedEvidence);
    expect(pausedReceipt.verified).toEqual([]);
    expect(pausedReceipt.counts).toEqual({ create: 0, update: 0, no_op: 0 });
    expect(pausedReceipt.pending).toEqual([
      { key: 'issue:bootstrap', digest: 'issue-v2', action: 'create' },
    ]);
    expect(pausedReceipt.remaining.map(({ key }) => key)).toEqual(['label:ready', 'milestone:m4']);
    expect(pausedReceipt.firstUnresolved).toEqual({
      entry: { key: 'issue:bootstrap', digest: 'issue-v2', action: 'create' },
      status: 'pending_readback',
    });

    const partialStatus = projectPlannerPartialStatus({
      binding,
      plan: initialPlan,
      evidence: pausedEvidence,
    });
    expect(partialStatus.status).toBe('partial');
    expect(partialStatus.totals).toEqual({ verified: 0, pending: 1, remaining: 2 });
    expect(partialStatus.next).toEqual({
      label: 'Issue 1',
      status: 'awaiting reconciliation',
    });
    expect(partialStatus.comment).toContain('Awaiting reconciliation (1)');
    expect(() =>
      renderVerifiedReceiptComment({
        binding,
        approvedBinding: binding,
        plan: initialPlan,
        evidence: pausedEvidence,
        approvedCounts,
        issueNumbers,
        ready: 1,
        projectUrl,
        firstViewUrl,
      }),
    ).toThrow('incomplete readback');

    // 3. Refresh the paged inventory with the newly created issue now present.
    state.issues.push({ key: 'issue:bootstrap', id: 'issue-401', digest: 'issue-v2' });
    const refreshedInventory = await readRepositoryInventory(source, repository);
    const refreshedPlan = planObjectDiff(repository, approved, refreshedInventory);
    expect(refreshedPlan).toEqual([
      { key: 'issue:bootstrap', digest: 'issue-v2', action: 'no_op', id: 'issue-401' },
      { key: 'label:ready', digest: 'label-v2', action: 'update', id: 'label-14' },
      { key: 'milestone:m4', digest: 'milestone-v1', action: 'no_op', id: 'milestone-3' },
    ]);
    // A begin_write from the original plan cannot be replayed against a no_op refreshed proposal.
    expect(() => projectPartialWriteReceipt(binding, refreshedPlan, pausedEvidence)).toThrow(
      'invalid write start',
    );

    // Refreshing the inventory alone does not resolve the original receipt.
    const stillPending = projectPartialWriteReceipt(binding, initialPlan, pausedEvidence);
    expect(stillPending.verified).toEqual([]);
    expect(stillPending.firstUnresolved).toEqual({
      entry: { key: 'issue:bootstrap', digest: 'issue-v2', action: 'create' },
      status: 'pending_readback',
    });

    // 4. Negative controls: foreign draft, changed digest binding, and stale readback digest.
    expect(() => projectPartialWriteReceipt(foreignBinding, initialPlan, pausedEvidence)).toThrow(
      'binding mismatch',
    );
    expect(() =>
      projectPartialWriteReceipt(changedDigestBinding, initialPlan, pausedEvidence),
    ).toThrow('binding mismatch');
    expect(() =>
      renderVerifiedReceiptComment({
        binding,
        approvedBinding: foreignBinding,
        plan: initialPlan,
        evidence: pausedEvidence,
        approvedCounts,
        issueNumbers,
        ready: 1,
        projectUrl,
        firstViewUrl,
      }),
    ).toThrow('approved binding mismatch');
    expect(() =>
      renderVerifiedReceiptComment({
        binding,
        approvedBinding: changedDigestBinding,
        plan: initialPlan,
        evidence: pausedEvidence,
        approvedCounts,
        issueNumbers,
        ready: 1,
        projectUrl,
        firstViewUrl,
      }),
    ).toThrow('approved binding mismatch');

    const mismatchedDigestReadback: ReceiptEvidence = {
      binding,
      key: 'issue:bootstrap',
      type: 'read_back',
      observation: { key: 'issue:bootstrap', id: 'issue-401', digest: 'issue-v1-stale' },
    };
    const stillPendingAfterMismatch = projectPartialWriteReceipt(binding, initialPlan, [
      ...pausedEvidence,
      mismatchedDigestReadback,
    ]);
    expect(stillPendingAfterMismatch.verified).toEqual([]);
    expect(stillPendingAfterMismatch.pending.map(({ key }) => key)).toEqual(['issue:bootstrap']);

    // 5. Supply matching readbacks for the original plan; original action counts are preserved.
    const completedEvidence: ReceiptEvidence[] = [
      ...pausedEvidence,
      {
        binding,
        key: 'issue:bootstrap',
        type: 'read_back',
        observation: { key: 'issue:bootstrap', id: 'issue-401', digest: 'issue-v2' },
      },
      { binding, key: 'label:ready', type: 'begin_write', atMs: 1025 },
      {
        binding,
        key: 'label:ready',
        type: 'read_back',
        observation: { key: 'label:ready', id: 'label-14', digest: 'label-v2' },
      },
      {
        binding,
        key: 'milestone:m4',
        type: 'read_back',
        observation: { key: 'milestone:m4', id: 'milestone-3', digest: 'milestone-v1' },
      },
    ];
    const completedReceipt = projectPartialWriteReceipt(binding, initialPlan, completedEvidence);
    expect(completedReceipt.firstUnresolved).toBeNull();
    expect(completedReceipt.pending).toEqual([]);
    expect(completedReceipt.remaining).toEqual([]);
    expect(completedReceipt.counts).toEqual({ create: 1, update: 1, no_op: 1 });
    expect(completedReceipt.verified.map(({ key, id, action }) => [key, id, action])).toEqual([
      ['issue:bootstrap', 'issue-401', 'create'],
      ['label:ready', 'label-14', 'update'],
      ['milestone:m4', 'milestone-3', 'no_op'],
    ]);
    expect(() =>
      projectPlannerPartialStatus({
        binding,
        plan: initialPlan,
        evidence: completedEvidence,
      }),
    ).toThrow('complete plan has no partial status');

    const comment = renderVerifiedReceiptComment({
      binding,
      approvedBinding: binding,
      plan: initialPlan,
      evidence: completedEvidence,
      approvedCounts,
      issueNumbers,
      ready: 1,
      projectUrl,
      firstViewUrl,
    });
    expect(comment).toBe(
      [
        '## Planning complete',
        '',
        'Created: 1; Updated: 1; Reused unchanged: 1',
        'Issues: 1; Labels: 1; Milestones: 1',
        'Sub-issue links: 0; Blocked-by links: 0',
        'Issue numbers: #401',
        'Ready issues: 1 of 1',
        `[Project](${projectUrl}) · [First view](${firstViewUrl})`,
      ].join('\n'),
    );
  });
});
