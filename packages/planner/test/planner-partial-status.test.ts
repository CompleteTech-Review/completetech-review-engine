import { describe, expect, it } from 'vitest';
import { projectPlannerPartialStatus } from '../src/planner-partial-status.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';

const binding: ReceiptBinding = {
  repository: 'repo',
  session: 'session',
  version: 2,
  digest: 'approved',
};
const plan: DiffEntry[] = [
  { key: 'issue:one', digest: 'one', action: 'create' },
  { key: 'label:two', digest: 'two', action: 'create' },
  { key: 'milestone:three', digest: 'three', action: 'no_op', id: 'm3' },
  { key: 'issue:four', digest: 'four', action: 'update', id: 'i4' },
];
const start = (key: DiffEntry['key'], atMs = 10): ReceiptEvidence => ({
  binding,
  type: 'begin_write',
  key,
  atMs,
});
const read = (key: DiffEntry['key'], id: string, digest: string): ReceiptEvidence => ({
  binding,
  type: 'read_back',
  key,
  observation: { key, id, digest },
});

describe('planner partial status preview', () => {
  it('shows a timed out first create as uncertain and does not suggest creating it again', () => {
    const status = projectPlannerPartialStatus({ binding, plan, evidence: [start('issue:one')] });

    expect(status.status).toBe('partial');
    expect(status.totals).toEqual({ verified: 0, pending: 1, remaining: 3 });
    expect(status.next).toEqual({ label: 'Issue 1', status: 'awaiting reconciliation' });
    expect(status.comment).toContain('Awaiting reconciliation (1)');
    expect(status.comment).not.toContain('Create Issue 1');
  });

  it('keeps a verified prefix, places a mismatch in reconciliation, and leaves later work unstarted', () => {
    const status = projectPlannerPartialStatus({
      binding,
      plan,
      evidence: [
        start('issue:one'),
        read('issue:one', 'i1', 'one'),
        start('label:two'),
        read('label:two', 'l2', 'wrong'),
      ],
    });

    expect(status.counts).toEqual({ create: 1, update: 0, no_op: 0 });
    expect(status.totals).toEqual({ verified: 1, pending: 1, remaining: 2 });
    expect(status.next).toEqual({ label: 'Label 1', status: 'awaiting reconciliation' });
    expect(status.comment).toContain('Verified: 1');
  });

  it('counts mixed unchanged objects and reports the first object yet to start', () => {
    const mixed: DiffEntry[] = [
      { key: 'label:a', digest: 'a', action: 'no_op', id: 'a' },
      { key: 'issue:b', digest: 'b', action: 'no_op', id: 'b' },
      { key: 'milestone:c', digest: 'c', action: 'create' },
    ];
    const status = projectPlannerPartialStatus({
      binding,
      plan: mixed,
      evidence: [read('label:a', 'a', 'a'), read('issue:b', 'b', 'b')],
    });

    expect(status.counts).toEqual({ create: 0, update: 0, no_op: 2 });
    expect(status.totals).toEqual({ verified: 2, pending: 0, remaining: 1 });
    expect(status.next).toEqual({ label: 'Milestone 1', status: 'not started' });
    expect(status.comment).toContain('Reused unchanged: 2');
  });

  it('does not render hostile object keys and includes exact totals when lists truncate', () => {
    const many = Array.from({ length: 10 }, (_, index): DiffEntry => ({
      key: `issue:<script>${index}\n[bad]` as DiffEntry['key'],
      digest: `d${index}`,
      action: 'create',
    }));
    const status = projectPlannerPartialStatus({
      binding,
      plan: many,
      evidence: many
        .slice(0, 9)
        .flatMap((entry, index) => [
          start(entry.key, index + 1),
          read(entry.key, `id${index}`, entry.digest),
        ]),
    });

    expect(status.comment).not.toContain('<script>');
    expect(status.comment).not.toContain('[bad]');
    expect(status.comment).toContain('Verified: 9');
    expect(status.comment).toContain('Showing 8 of 9');
    expect(status.totals.verified).toBe(9);
  });

  it('uses resumed matching readback to move an uncertain create into the verified prefix', () => {
    const status = projectPlannerPartialStatus({
      binding,
      plan,
      evidence: [start('issue:one'), read('issue:one', 'i1', 'one')],
    });

    expect(status.counts.create).toBe(1);
    expect(status.totals).toEqual({ verified: 1, pending: 0, remaining: 3 });
    expect(status.next).toEqual({ label: 'Label 1', status: 'not started' });
  });

  it('refuses to label a complete plan partial', () => {
    const evidence: ReceiptEvidence[] = [
      start('issue:one'),
      read('issue:one', 'new-0', 'one'),
      start('label:two', 2),
      read('label:two', 'new-1', 'two'),
      read('milestone:three', 'm3', 'three'),
      start('issue:four', 4),
      read('issue:four', 'i4', 'four'),
    ];
    expect(() => projectPlannerPartialStatus({ binding, plan, evidence })).toThrow('complete');
  });
});
