import type { ProjectInventory } from './project-additions.js';
import { renderReceiptProjectViewBindingComment } from './receipt-project-view-binding.js';
import { planObjectDiff, type ApprovedObject, type InventorySnapshot } from './plan-object-diff.js';
import type { ReceiptBinding } from './partial-write-receipt.js';

type Kind = 'issue' | 'label' | 'milestone' | 'sub_issue' | 'blocked_by';
type ReceiptProjectViewBindingInput = Parameters<typeof renderReceiptProjectViewBindingComment>[0];
type ReceiptApprovedRosterBindingInput = Omit<
  ReceiptProjectViewBindingInput,
  'plan' | 'approvedCounts' | 'inventory'
> &
  Readonly<{
    inventory: ProjectInventory;
    objectInventory: InventorySnapshot;
    approvedObjects: readonly ApprovedObject[];
  }>;

function sameBinding(a: ReceiptBinding | undefined, b: ReceiptBinding | undefined): boolean {
  return Boolean(
    a &&
    b &&
    a.repository === b.repository &&
    a.session === b.session &&
    a.version === b.version &&
    a.digest === b.digest,
  );
}

/** Derive the receipt plan and counts from the exact approved roster before rendering. */
export function renderReceiptApprovedRosterBindingComment(
  input: ReceiptApprovedRosterBindingInput,
): string {
  if (!input || !sameBinding(input.binding, input.approvedBinding))
    throw new Error('approved receipt binding mismatch');

  const plan = planObjectDiff(
    input.approvedBinding.repository,
    input.approvedObjects,
    input.objectInventory,
  );
  const approvedCounts: Record<Kind, number> = {
    issue: 0,
    label: 0,
    milestone: 0,
    sub_issue: 0,
    blocked_by: 0,
  };
  for (const object of input.approvedObjects) {
    const kind = object.key.slice(0, object.key.indexOf(':')) as Kind;
    approvedCounts[kind]++;
  }

  const {
    approvedObjects: _approvedObjects,
    objectInventory: _objectInventory,
    ...receiptInput
  } = input;
  return renderReceiptProjectViewBindingComment({ ...receiptInput, plan, approvedCounts });
}
