import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from './partial-write-receipt.js';
import type { DiffEntry } from './plan-object-diff.js';

type Kind = 'issue' | 'milestone' | 'label' | 'sub_issue' | 'blocked_by';
type ActionCounts = Readonly<{ create: number; update: number; reuse: number; total: number }>;

export type ReceiptDiffBreakdownRow = ActionCounts & Readonly<{ kind: Kind }>;
export type ReceiptDiffBreakdown = Readonly<{
  rows: readonly ReceiptDiffBreakdownRow[];
  totals: ActionCounts;
}>;

export type ReceiptDiffBreakdownInput = Readonly<{
  binding: ReceiptBinding;
  plan: readonly DiffEntry[];
  evidence: readonly ReceiptEvidence[];
  approvedCounts: Readonly<Record<Kind, number>>;
}>;

const kinds: readonly Kind[] = ['issue', 'milestone', 'label', 'sub_issue', 'blocked_by'];
const labels: Readonly<Record<Kind, string>> = {
  issue: 'Issues',
  milestone: 'Milestones',
  label: 'Labels',
  sub_issue: 'Sub-issue links',
  blocked_by: 'Blocked-by links',
};

/** Derive a kind-by-action breakdown from a completely read-back ordered plan. */
export function projectReceiptDiffBreakdown(
  input: ReceiptDiffBreakdownInput,
): ReceiptDiffBreakdown {
  const receipt = projectPartialWriteReceipt(input.binding, input.plan, input.evidence);
  if (
    receipt.firstUnresolved ||
    receipt.pending.length ||
    receipt.remaining.length ||
    receipt.verified.length !== input.plan.length
  )
    throw new Error('incomplete readback');

  const matrix: Record<Kind, { create: number; update: number; reuse: number }> = {
    issue: { create: 0, update: 0, reuse: 0 },
    milestone: { create: 0, update: 0, reuse: 0 },
    label: { create: 0, update: 0, reuse: 0 },
    sub_issue: { create: 0, update: 0, reuse: 0 },
    blocked_by: { create: 0, update: 0, reuse: 0 },
  };
  for (const object of receipt.verified) {
    const kind = object.key.slice(0, object.key.indexOf(':')) as Kind;
    if (!kinds.includes(kind)) throw new Error('invalid object kind');
    const column = object.action === 'no_op' ? 'reuse' : object.action;
    matrix[kind][column]++;
  }

  for (const kind of kinds) {
    const rowTotal = matrix[kind].create + matrix[kind].update + matrix[kind].reuse;
    if (
      !input.approvedCounts ||
      !Number.isSafeInteger(input.approvedCounts[kind]) ||
      input.approvedCounts[kind] < 0 ||
      input.approvedCounts[kind] !== rowTotal
    )
      throw new Error('approved counts mismatch');
  }

  const rows = kinds.map((kind) => {
    const counts = matrix[kind];
    return { kind, ...counts, total: counts.create + counts.update + counts.reuse };
  });
  const totals = rows.reduce(
    (sum, row) => ({
      create: sum.create + row.create,
      update: sum.update + row.update,
      reuse: sum.reuse + row.reuse,
      total: sum.total + row.total,
    }),
    { create: 0, update: 0, reuse: 0, total: 0 },
  );
  if (
    totals.create !== receipt.counts.create ||
    totals.update !== receipt.counts.update ||
    totals.reuse !== receipt.counts.no_op ||
    totals.total !== receipt.verified.length
  )
    throw new Error('breakdown totals mismatch');
  return { rows, totals };
}

/** Render only fixed kind labels and counts; object keys and content are never included. */
export function renderReceiptDiffBreakdown(breakdown: ReceiptDiffBreakdown): string {
  const rows = breakdown.rows.map(
    (row) =>
      `${labels[row.kind]}: create ${row.create}, update ${row.update}, reused ${row.reuse} (total ${row.total})`,
  );
  const { create, update, reuse, total } = breakdown.totals;
  return [
    ...rows,
    `Breakdown totals: create ${create}, update ${update}, reused ${reuse} (total ${total})`,
  ].join('\n');
}
