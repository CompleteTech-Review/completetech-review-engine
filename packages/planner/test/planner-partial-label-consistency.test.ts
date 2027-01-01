import { describe, expect, it } from 'vitest';
import type { DiffEntry } from '../src/plan-object-diff.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';
import { projectPlannerPartialStatus } from '../src/planner-partial-status.js';

const binding: ReceiptBinding = {
  repository: 'repo',
  session: 'session',
  version: 3,
  digest: 'approved-digest',
};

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

function buildMixedPlan(): DiffEntry[] {
  return [
    { key: 'issue:alpha', digest: 'd-issue-1', action: 'create' },
    { key: 'label:beta', digest: 'd-label-1', action: 'update', id: 'l-1' },
    { key: 'milestone:gamma', digest: 'd-milestone-1', action: 'no_op', id: 'm-1' },
    { key: 'issue:delta', digest: 'd-issue-2', action: 'update', id: 'i-2' },
    { key: 'issue:epsilon', digest: 'd-issue-3', action: 'create' },
    { key: 'issue:rem-4', digest: 'd-issue-4', action: 'create' },
    { key: 'label:rem-2', digest: 'd-label-2', action: 'create' },
    { key: 'issue:rem-5', digest: 'd-issue-5', action: 'create' },
    { key: 'milestone:rem-2', digest: 'd-milestone-2', action: 'create' },
    { key: 'issue:rem-6', digest: 'd-issue-6', action: 'create' },
    { key: 'sub_issue:rem-1', digest: 'd-sub-1', action: 'create' },
    { key: 'blocked_by:rem-1', digest: 'd-blk-1', action: 'create' },
    { key: 'issue:rem-7', digest: 'd-issue-7', action: 'create' },
    { key: 'label:rem-3', digest: 'd-label-3', action: 'create' },
    { key: 'issue:rem-8', digest: 'd-issue-8', action: 'create' },
  ];
}

function makePlanInput(
  firstPlan: readonly DiffEntry[],
  secondPlan: readonly DiffEntry[],
  evidence: readonly ReceiptEvidence[],
) {
  let reads = 0;
  const input = {
    binding,
    evidence,
    get plan(): readonly DiffEntry[] {
      reads += 1;
      return reads === 1 ? firstPlan : secondPlan;
    },
  };
  return { input, getReads: () => reads };
}

function assertNoRawKeysOrUndefined(comment: string, ...plans: readonly (readonly DiffEntry[])[]) {
  expect(comment).not.toContain('undefined');
  for (const plan of plans) {
    for (const entry of plan) {
      expect(comment).not.toContain(entry.key);
    }
  }
}

describe('planner partial label consistency', () => {
  it('keeps labels aligned with receipt evidence when a second plan read reorders entries', () => {
    const plan = buildMixedPlan();
    const reordered = [...plan].reverse();
    const evidence: ReceiptEvidence[] = [
      start('issue:alpha', 1),
      read('issue:alpha', 'i-1', 'd-issue-1'),
      start('label:beta', 2),
      read('label:beta', 'l-1', 'd-label-1'),
      read('milestone:gamma', 'm-1', 'd-milestone-1'),
      start('issue:delta', 3),
      read('issue:delta', 'i-2', 'd-issue-2'),
      start('issue:epsilon', 4),
    ];

    const { input, getReads } = makePlanInput(plan, reordered, evidence);
    const status = projectPlannerPartialStatus(input);

    expect(getReads()).toBe(1);
    expect(status.counts).toEqual({ create: 1, update: 2, no_op: 1 });
    expect(status.totals).toEqual({ verified: 4, pending: 1, remaining: 10 });
    expect(status.next).toEqual({ label: 'Issue 3', status: 'awaiting reconciliation' });
    expect(status.comment).toBe(
      [
        '## Partial planning result',
        '',
        'Verified: 4 (Created: 1; Updated: 2; Reused unchanged: 1)',
        'Verified creations (1)',
        '- Issue 1',
        'Verified updates (2)',
        '- Label 1',
        '- Issue 2',
        'Verified unchanged objects (1)',
        '- Milestone 1',
        'Awaiting reconciliation (1)',
        '- Issue 3',
        'Not started (10)',
        '- Issue 4',
        '- Label 2',
        '- Issue 5',
        '- Milestone 2',
        '- Issue 6',
        '- Sub Issue 1',
        '- Blocked By 1',
        '- Issue 7',
        '- Showing 8 of 10',
        'Next unresolved: Issue 3 — awaiting reconciliation.',
      ].join('\n'),
    );
    assertNoRawKeysOrUndefined(status.comment, plan, reordered);
  });

  it('keeps labels aligned with receipt evidence when a second plan read changes object kinds', () => {
    const plan = buildMixedPlan();
    const kindSwap: Record<string, string> = {
      issue: 'milestone',
      label: 'sub_issue',
      milestone: 'blocked_by',
      sub_issue: 'label',
      blocked_by: 'issue',
    };
    const mutatedKinds: DiffEntry[] = plan.map((entry) => {
      const sep = entry.key.indexOf(':');
      const kind = entry.key.slice(0, sep);
      const rest = entry.key.slice(sep + 1);
      return { ...entry, key: `${kindSwap[kind]}:${rest}` as DiffEntry['key'] };
    });

    const evidence: ReceiptEvidence[] = [
      start('issue:alpha', 1),
      read('issue:alpha', 'i-1', 'd-issue-1'),
      start('label:beta', 2),
      read('label:beta', 'l-1', 'd-label-1'),
      read('milestone:gamma', 'm-1', 'd-milestone-1'),
      start('issue:delta', 3),
      read('issue:delta', 'i-2', 'd-issue-2'),
      start('issue:epsilon', 4),
    ];

    const { input, getReads } = makePlanInput(plan, mutatedKinds, evidence);
    const status = projectPlannerPartialStatus(input);

    expect(getReads()).toBe(1);
    expect(status.next).toEqual({ label: 'Issue 3', status: 'awaiting reconciliation' });
    expect(status.comment).toContain('Verified creations (1)\n- Issue 1');
    expect(status.comment).toContain('Verified updates (2)\n- Label 1\n- Issue 2');
    expect(status.comment).toContain('Verified unchanged objects (1)\n- Milestone 1');
    expect(status.comment).toContain('Awaiting reconciliation (1)\n- Issue 3');
    expect(status.comment).toContain('- Showing 8 of 10');
    assertNoRawKeysOrUndefined(status.comment, plan, mutatedKinds);
  });

  it('preserves exact labels and display cutoff after reconciling the uncertain write', () => {
    const plan = buildMixedPlan();
    const reordered = [...plan].reverse();
    const evidence: ReceiptEvidence[] = [
      start('issue:alpha', 1),
      read('issue:alpha', 'i-1', 'd-issue-1'),
      start('label:beta', 2),
      read('label:beta', 'l-1', 'd-label-1'),
      read('milestone:gamma', 'm-1', 'd-milestone-1'),
      start('issue:delta', 3),
      read('issue:delta', 'i-2', 'd-issue-2'),
      start('issue:epsilon', 4),
      read('issue:epsilon', 'i-3', 'd-issue-3'),
    ];

    const { input, getReads } = makePlanInput(plan, reordered, evidence);
    const status = projectPlannerPartialStatus(input);

    expect(getReads()).toBe(1);
    expect(status.counts).toEqual({ create: 2, update: 2, no_op: 1 });
    expect(status.totals).toEqual({ verified: 5, pending: 0, remaining: 10 });
    expect(status.next).toEqual({ label: 'Issue 4', status: 'not started' });
    expect(status.comment).toBe(
      [
        '## Partial planning result',
        '',
        'Verified: 5 (Created: 2; Updated: 2; Reused unchanged: 1)',
        'Verified creations (2)',
        '- Issue 1',
        '- Issue 3',
        'Verified updates (2)',
        '- Label 1',
        '- Issue 2',
        'Verified unchanged objects (1)',
        '- Milestone 1',
        'Awaiting reconciliation (0)',
        'Not started (10)',
        '- Issue 4',
        '- Label 2',
        '- Issue 5',
        '- Milestone 2',
        '- Issue 6',
        '- Sub Issue 1',
        '- Blocked By 1',
        '- Issue 7',
        '- Showing 8 of 10',
        'Next unresolved: Issue 4 — not started.',
      ].join('\n'),
    );
    assertNoRawKeysOrUndefined(status.comment, plan, reordered);
  });

  it('shows exact labels without a truncation line when remaining count equals the display cutoff', () => {
    const plan: DiffEntry[] = [
      { key: 'issue:start', digest: 'd-0', action: 'create' },
      ...Array.from({ length: 8 }, (_, index): DiffEntry => ({
        key: `${index % 2 === 0 ? 'issue' : 'label'}:suffix-${index}`,
        digest: `d-s-${index}`,
        action: 'create',
      })),
    ];
    const mutated = plan.map((entry) => ({
      ...entry,
      key: entry.key.replace(/^issue:/, 'milestone:') as DiffEntry['key'],
    }));
    const evidence: ReceiptEvidence[] = [
      start('issue:start', 1),
      read('issue:start', 'i-0', 'd-0'),
    ];

    const { input, getReads } = makePlanInput(plan, mutated, evidence);
    const status = projectPlannerPartialStatus(input);

    expect(getReads()).toBe(1);
    expect(status.totals).toEqual({ verified: 1, pending: 0, remaining: 8 });
    expect(status.next).toEqual({ label: 'Issue 2', status: 'not started' });
    expect(status.comment).not.toContain('Showing 8 of');
    expect(status.comment).toContain(
      '- Issue 2\n- Label 1\n- Issue 3\n- Label 2\n- Issue 4\n- Label 3\n- Issue 5\n- Label 4',
    );
    assertNoRawKeysOrUndefined(status.comment, plan, mutated);
  });
});
