import { verifyDefaultViewPreservation } from './default-view-preservation.js';
import { renderReceiptApprovedRosterBindingComment } from './receipt-approved-roster-binding.js';

type ReceiptApprovedRosterBindingInput = Parameters<
  typeof renderReceiptApprovedRosterBindingComment
>[0];
type ViewProposal = Parameters<typeof verifyDefaultViewPreservation>[2][number];

export type ProjectViewReceiptPreservationInput = ReceiptApprovedRosterBindingInput &
  Readonly<{
    preWriteInventory: ReceiptApprovedRosterBindingInput['inventory'];
    approvedViewProposals: readonly ViewProposal[];
  }>;

/** Require verified default and existing Project view preservation before rendering the roster receipt. */
export function renderProjectViewPreservedReceiptComment(
  input: ProjectViewReceiptPreservationInput,
): string {
  if (!input) throw new Error('missing receipt preservation input');

  const { preWriteInventory, approvedViewProposals, ...receiptInput } = input;
  const expectedProjectId = receiptInput.expectedProjectId;
  const finalInventory = receiptInput.inventory;

  if (
    !preWriteInventory ||
    !finalInventory ||
    typeof expectedProjectId !== 'string' ||
    !expectedProjectId ||
    expectedProjectId.trim() !== expectedProjectId ||
    preWriteInventory.projectId !== expectedProjectId ||
    finalInventory.projectId !== expectedProjectId
  )
    throw new Error('Project inventory binding mismatch');

  const preservation = verifyDefaultViewPreservation(
    preWriteInventory,
    finalInventory,
    approvedViewProposals,
  );
  if (preservation.status !== 'verified') {
    const kinds = Array.from(new Set(preservation.discrepancies.map((item) => item.kind))).join(
      ', ',
    );
    throw new Error(
      `default view preservation check failed (${preservation.status}${kinds ? `: ${kinds}` : ''})`,
    );
  }

  return renderReceiptApprovedRosterBindingComment({
    ...receiptInput,
    expectedProjectId,
    inventory: finalInventory,
  });
}
