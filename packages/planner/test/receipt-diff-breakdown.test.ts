import { describe, expect, it } from 'vitest';
import {
  projectReceiptDiffBreakdown,
  renderReceiptDiffBreakdown,
} from '../src/receipt-diff-breakdown.js';
import type { DiffEntry } from '../src/plan-object-diff.js';
import type { ReceiptBinding, ReceiptEvidence } from '../src/partial-write-receipt.js';

const binding: ReceiptBinding = {
  repository: 'repo',
  session: 'session',
  version: 1,
  digest: 'draft',
};

function evidenceFor(plan: readonly DiffEntry[], forBinding = binding): ReceiptEvidence[] {
  return plan.flatMap((entry, index) => [
    ...(entry.action === 'no_op'
      ? []
      : [{ binding: forBinding, key: entry.key, type: 'begin_write' as const, atMs: index }]),
    {
      binding: forBinding,
      key: entry.key,
      type: 'read_back' as const,
      observation: {
        key: entry.key,
        digest: entry.digest,
        id: entry.action === 'create' ? `created-${index}` : entry.id,
      },
    },
  ]);
}

const plan: DiffEntry[] = [
  { key: 'issue:secret body title', digest: 'issue-body-secret', action: 'create' },
  { key: 'issue:existing', digest: 'issue-body-next', action: 'update', id: 'issue-id' },
  { key: 'issue:reused', digest: 'issue-body-same', action: 'no_op', id: 'issue-reused-id' },
  { key: 'milestone:planning', digest: 'milestone-body', action: 'no_op', id: 'milestone-id' },
  { key: 'label:security', digest: 'label-body', action: 'create' },
  { key: 'label:ready', digest: 'label-body-next', action: 'update', id: 'label-id' },
  { key: 'sub_issue:parent-child', digest: 'sub-link-body', action: 'create' },
  { key: 'blocked_by:child-blocker', digest: 'blocked-link-body', action: 'no_op', id: 'edge-id' },
];
const approvedCounts = { issue: 3, milestone: 1, label: 2, sub_issue: 1, blocked_by: 1 } as const;

describe('receipt diff breakdown', () => {
  it('breaks down mixed actions by kind and reconciles row and column totals', () => {
    const result = projectReceiptDiffBreakdown({
      binding,
      plan,
      evidence: evidenceFor(plan),
      approvedCounts,
    });
    expect(result.rows).toEqual([
      { kind: 'issue', create: 1, update: 1, reuse: 1, total: 3 },
      { kind: 'milestone', create: 0, update: 0, reuse: 1, total: 1 },
      { kind: 'label', create: 1, update: 1, reuse: 0, total: 2 },
      { kind: 'sub_issue', create: 1, update: 0, reuse: 0, total: 1 },
      { kind: 'blocked_by', create: 0, update: 0, reuse: 1, total: 1 },
    ]);
    expect(result.totals).toEqual({ create: 3, update: 2, reuse: 3, total: 8 });
    expect(result.totals).toEqual({
      create: result.rows.reduce((sum, row) => sum + row.create, 0),
      update: result.rows.reduce((sum, row) => sum + row.update, 0),
      reuse: result.rows.reduce((sum, row) => sum + row.reuse, 0),
      total: result.rows.reduce((sum, row) => sum + row.total, 0),
    });
    expect(renderReceiptDiffBreakdown(result)).toBe(
      [
        'Issues: create 1, update 1, reused 1 (total 3)',
        'Milestones: create 0, update 0, reused 1 (total 1)',
        'Labels: create 1, update 1, reused 0 (total 2)',
        'Sub-issue links: create 1, update 0, reused 0 (total 1)',
        'Blocked-by links: create 0, update 0, reused 1 (total 1)',
        'Breakdown totals: create 3, update 2, reused 3 (total 8)',
      ].join('\n'),
    );
  });

  it('handles an all-reused verified plan', () => {
    const reused: DiffEntry[] = [
      { key: 'issue:one', digest: 'same', action: 'no_op', id: 'one' },
      { key: 'label:two', digest: 'same', action: 'no_op', id: 'two' },
    ];
    const result = projectReceiptDiffBreakdown({
      binding,
      plan: reused,
      evidence: evidenceFor(reused),
      approvedCounts: { issue: 1, milestone: 0, label: 1, sub_issue: 0, blocked_by: 0 },
    });
    expect(result.totals).toEqual({ create: 0, update: 0, reuse: 2, total: 2 });
  });

  it('rejects evidence from another draft and duplicate objects', () => {
    expect(() =>
      projectReceiptDiffBreakdown({
        binding,
        plan,
        evidence: evidenceFor(plan, { ...binding, version: 2 }),
        approvedCounts,
      }),
    ).toThrow();
    const duplicate = [plan[0]!, plan[0]!];
    expect(() =>
      projectReceiptDiffBreakdown({
        binding,
        plan: duplicate,
        evidence: [],
        approvedCounts,
      }),
    ).toThrow();
    const duplicateIdentity: DiffEntry[] = [
      { key: 'issue:first', digest: 'a', action: 'no_op', id: 'same' },
      { key: 'label:second', digest: 'b', action: 'no_op', id: 'same' },
    ];
    expect(() =>
      projectReceiptDiffBreakdown({
        binding,
        plan: duplicateIdentity,
        evidence: evidenceFor(duplicateIdentity),
        approvedCounts: { issue: 1, milestone: 0, label: 1, sub_issue: 0, blocked_by: 0 },
      }),
    ).toThrow();
  });

  it('rejects missing readback and approved totals that do not match the plan', () => {
    expect(() =>
      projectReceiptDiffBreakdown({
        binding,
        plan,
        evidence: evidenceFor(plan).slice(0, -1),
        approvedCounts,
      }),
    ).toThrow();
    expect(() =>
      projectReceiptDiffBreakdown({
        binding,
        plan,
        evidence: evidenceFor(plan),
        approvedCounts: { ...approvedCounts, issue: 4 },
      }),
    ).toThrow();
  });

  it('renders fixed kind names and counts without plan keys, digests, or identities', () => {
    const result = projectReceiptDiffBreakdown({
      binding,
      plan,
      evidence: evidenceFor(plan),
      approvedCounts,
    });
    const rendered = renderReceiptDiffBreakdown(result);
    for (const privateValue of [
      'secret body title',
      'issue-body-secret',
      'issue-id',
      'issue-reused-id',
    ]) {
      expect(rendered).not.toContain(privateValue);
    }
  });
});
