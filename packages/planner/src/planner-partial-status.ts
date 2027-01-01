import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from './partial-write-receipt.js';
import type { DiffEntry, ObjectKey } from './plan-object-diff.js';

const DISPLAY_LIMIT = 8;
type Action = DiffEntry['action'];
type StatusLabel = Readonly<{ label: string; status: 'awaiting reconciliation' | 'not started' }>;

export type PlannerPartialStatus = Readonly<{
  status: 'partial';
  counts: Readonly<Record<Action, number>>;
  totals: Readonly<{ verified: number; pending: number; remaining: number }>;
  next: StatusLabel;
  comment: string;
}>;

function labelsFor(entries: readonly Readonly<{ key: ObjectKey }>[]): Map<ObjectKey, string> {
  const counts = new Map<string, number>();
  return new Map(
    entries.map(({ key }) => {
      const kind = key.slice(0, key.indexOf(':'));
      const ordinal = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, ordinal);
      const title = kind.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
      return [key, `${title} ${ordinal}`];
    }),
  );
}

function listedSection(title: string, labels: readonly string[]): string[] {
  const lines = [`${title} (${labels.length})`];
  for (const label of labels.slice(0, DISPLAY_LIMIT)) lines.push(`- ${label}`);
  if (labels.length > DISPLAY_LIMIT) lines.push(`- Showing ${DISPLAY_LIMIT} of ${labels.length}`);
  return lines;
}

/** Render a bounded local preview from approved-plan and ordered receipt evidence. */
export function projectPlannerPartialStatus(
  input: Readonly<{
    binding: ReceiptBinding;
    plan: readonly DiffEntry[];
    evidence: readonly ReceiptEvidence[];
  }>,
): PlannerPartialStatus {
  const receipt = projectPartialWriteReceipt(input.binding, input.plan, input.evidence);
  if (!receipt.firstUnresolved) throw new Error('complete plan has no partial status');

  const labels = labelsFor([...receipt.verified, ...receipt.pending, ...receipt.remaining]);
  const byAction = (action: Action) =>
    receipt.verified
      .filter((object) => object.action === action)
      .map((object) => labels.get(object.key)!);
  const creates = byAction('create');
  const updates = byAction('update');
  const unchanged = byAction('no_op');
  const pending = receipt.pending.map(({ key }) => labels.get(key)!);
  const remaining = receipt.remaining.map(({ key }) => labels.get(key)!);
  const next = {
    label: labels.get(receipt.firstUnresolved.entry.key)!,
    status:
      receipt.firstUnresolved.status === 'pending_readback'
        ? ('awaiting reconciliation' as const)
        : ('not started' as const),
  };
  const totals = {
    verified: receipt.verified.length,
    pending: receipt.pending.length,
    remaining: receipt.remaining.length,
  };
  const comment = [
    '## Partial planning result',
    '',
    `Verified: ${totals.verified} (Created: ${receipt.counts.create}; Updated: ${receipt.counts.update}; Reused unchanged: ${receipt.counts.no_op})`,
    ...listedSection('Verified creations', creates),
    ...listedSection('Verified updates', updates),
    ...listedSection('Verified unchanged objects', unchanged),
    ...listedSection('Awaiting reconciliation', pending),
    ...listedSection('Not started', remaining),
    `Next unresolved: ${next.label} — ${next.status}.`,
  ].join('\n');

  return { status: 'partial', counts: receipt.counts, totals, next, comment };
}
