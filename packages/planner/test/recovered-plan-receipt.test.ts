import { describe, expect, it, vi } from 'vitest';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import { projectPartialWriteReceipt, type ReceiptEvidence } from '../src/partial-write-receipt.js';
import {
  planObjectDiff,
  type DiffEntry,
  type InventorySnapshot,
  type ObjectKey,
} from '../src/plan-object-diff.js';
import { renderVerifiedReceiptComment } from '../src/verified-receipt-comment.js';

const binding = {
  repository: 'repo:acme/planner',
  session: 'recovery-1',
  version: 8,
  digest: 'draft-8',
};
const approved = [
  { key: 'issue:bootstrap', digest: 'issue-v2' },
  { key: 'label:ready', digest: 'label-v2' },
  { key: 'milestone:launch', digest: 'milestone-v1' },
] as const;
const initialInventory: InventorySnapshot = {
  repository: binding.repository,
  complete: true,
  objects: [
    { key: 'label:ready', id: 'label-14', digest: 'label-v1' },
    { key: 'milestone:launch', id: 'milestone-3', digest: 'milestone-v1' },
  ],
};
const plan = planObjectDiff(binding.repository, approved, initialInventory);
const finalCounts = { issue: 1, label: 1, milestone: 1, sub_issue: 0, blocked_by: 0 };
const expectedIssues = [{ key: 'issue:bootstrap' as ObjectKey, number: 407 }];
const projectUrl = 'https://github.com/acme/projects/12';
const firstViewUrl = 'https://github.com/acme/projects/12/views/1';

describe('recovered paced plan receipt', () => {
  it('resumes an ambiguous remote create and renders only the complete verified result', async () => {
    expect(plan).toEqual([
      { key: 'issue:bootstrap', digest: 'issue-v2', action: 'create' },
      { key: 'label:ready', digest: 'label-v2', action: 'update', id: 'label-14' },
      { key: 'milestone:launch', digest: 'milestone-v1', action: 'no_op', id: 'milestone-3' },
    ]);

    const remote = new Map(initialInventory.objects.map((item) => [item.key, item]));
    const saved: ReceiptEvidence[] = [];
    const waits: number[] = [];
    let now = 100;
    let nextIssueNumber = 407;
    const persistEvidence = vi.fn(async (event: ReceiptEvidence) => {
      saved.push(event);
    });
    const write = vi.fn(async (entry: DiffEntry) => {
      if (entry.action === 'no_op') throw new Error('no-op must not write');
      const id = entry.action === 'create' ? `issue-${nextIssueNumber}` : entry.id;
      remote.set(entry.key, { key: entry.key, id, digest: entry.digest });
      if (entry.action === 'create') nextIssueNumber++;
      if (entry.key === 'issue:bootstrap')
        throw new Error('connection lost after remote acceptance');
    });
    const readBack = vi.fn(async (key: ObjectKey) => {
      if (
        key === 'issue:bootstrap' &&
        readBack.mock.calls.filter(([called]) => called === key).length === 1
      )
        throw new Error('readback unavailable');
      return remote.get(key) ?? null;
    });
    const ports = {
      persistEvidence,
      write,
      readBack,
      clock: {
        now: () => now,
        waitUntil: async (deadline: number) => {
          waits.push(deadline);
          now = Math.max(now, deadline);
        },
      },
    };

    const interrupted = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [],
      ports,
      minimumWriteIntervalMs: 25,
      notBeforeMs: 125,
    });
    expect(interrupted.receipt.counts).toEqual({ create: 0, update: 0, no_op: 0 });
    expect(interrupted.receipt.pending.map(({ key }) => key)).toEqual(['issue:bootstrap']);
    expect(interrupted.receipt.remaining.map(({ key }) => key)).toEqual([
      'label:ready',
      'milestone:launch',
    ]);
    expect(interrupted.stoppedBecause).toBe('readback_unavailable');
    expect(remote.get('issue:bootstrap')).toEqual({
      key: 'issue:bootstrap',
      id: 'issue-407',
      digest: 'issue-v2',
    });
    expect(() =>
      renderVerifiedReceiptComment({
        binding,
        approvedBinding: binding,
        plan,
        evidence: interrupted.evidence,
        approvedCounts: finalCounts,
        issueNumbers: expectedIssues,
        ready: 1,
        projectUrl,
        firstViewUrl,
      }),
    ).toThrow('incomplete readback');

    const changedBinding = { ...binding, digest: 'edited-draft-8' };
    expect(() => projectPartialWriteReceipt(changedBinding, plan, interrupted.evidence)).toThrow(
      'binding mismatch',
    );
    expect(() =>
      renderVerifiedReceiptComment({
        binding: changedBinding,
        approvedBinding: binding,
        plan,
        evidence: interrupted.evidence,
        approvedCounts: finalCounts,
        issueNumbers: expectedIssues,
        ready: 1,
        projectUrl,
        firstViewUrl,
      }),
    ).toThrow('approved binding mismatch');

    const recovered = await driveProjectPartialWriteReceipt({
      binding,
      plan,
      evidence: [...saved],
      ports,
      minimumWriteIntervalMs: 25,
      notBeforeMs: 125,
    });
    expect(recovered.receipt.firstUnresolved).toBeNull();
    expect(recovered.receipt.counts).toEqual({ create: 1, update: 1, no_op: 1 });
    expect(recovered.receipt.verified.map(({ key, id }) => [key, id])).toEqual([
      ['issue:bootstrap', 'issue-407'],
      ['label:ready', 'label-14'],
      ['milestone:launch', 'milestone-3'],
    ]);
    expect(write.mock.calls.map(([entry]) => entry.key)).toEqual([
      'issue:bootstrap',
      'label:ready',
    ]);
    expect(waits).toEqual([125, 150]);
    expect(saved).toEqual(recovered.evidence);
    const conflictingReadback: ReceiptEvidence = {
      binding,
      type: 'read_back',
      key: 'issue:bootstrap',
      observation: { key: 'issue:bootstrap', id: 'issue-999', digest: 'issue-v2' },
    };
    expect(() =>
      projectPartialWriteReceipt(binding, plan, [...recovered.evidence, conflictingReadback]),
    ).toThrow('conflicting readback');

    const comment = renderVerifiedReceiptComment({
      binding,
      approvedBinding: binding,
      plan,
      evidence: recovered.evidence,
      approvedCounts: finalCounts,
      issueNumbers: expectedIssues,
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
        'Issue numbers: #407',
        'Ready issues: 1 of 1',
        `[Project](${projectUrl}) · [First view](${firstViewUrl})`,
      ].join('\n'),
    );
  });
});
