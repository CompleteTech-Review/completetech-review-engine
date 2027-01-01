import { projectPartialWriteReceipt, type ReceiptBinding } from './partial-write-receipt.js';
import { planObjectDiff, type ObjectKey } from './plan-object-diff.js';
import {
  comparePlannerReleaseReadback,
  type ReleaseFieldObservation,
} from './planner-release-readback.js';
import {
  renderProjectViewPreservedReceiptComment,
  type ProjectViewReceiptPreservationInput,
} from './project-view-receipt-preservation.js';
import type { ReleaseFieldInput, ReleaseMilestoneObservation } from './release-field-values.js';

export type ApprovedIssueMilestone = Readonly<{
  binding: ReceiptBinding;
  issueKey: ObjectKey;
  milestoneId: string;
}>;

export type IssueMilestoneObservation = Readonly<{
  binding: ReceiptBinding;
  projectId: string;
  issueKey: ObjectKey;
  issueReadbackId: string;
  itemId: string;
  milestoneId: string;
}>;

export type ReleaseMilestoneReceiptProofInput = ProjectViewReceiptPreservationInput &
  Readonly<{
    releaseFieldInput: ReleaseFieldInput;
    releaseMilestones: ReleaseMilestoneObservation;
    releaseFieldObservations: readonly ReleaseFieldObservation[];
    approvedIssueMilestones: readonly ApprovedIssueMilestone[];
    issueMilestoneReadbacks: readonly IssueMilestoneObservation[];
  }>;

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
  );
}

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

function isBoundedList(value: unknown, max: number): value is readonly unknown[] {
  return Array.isArray(value) && value.length <= max;
}

/**
 * Verify that each approved issue's actually observed milestone ID matches its approved milestone
 * and Release assignment within the same receipt binding before delegating to
 * comparePlannerReleaseReadback and renderProjectViewPreservedReceiptComment.
 */
export function renderReleaseMilestoneReceiptComment(
  input: ReleaseMilestoneReceiptProofInput,
): string {
  if (!input) throw new Error('missing release milestone receipt proof input');

  const {
    releaseFieldInput,
    releaseMilestones,
    releaseFieldObservations,
    approvedIssueMilestones,
    issueMilestoneReadbacks,
    ...receiptInput
  } = input;

  const {
    binding,
    approvedBinding,
    approvedObjects,
    objectInventory,
    evidence,
    expectedProjectId,
    inventory: finalInventory,
    preWriteInventory,
  } = receiptInput;

  if (!validId(expectedProjectId) || !sameBinding(binding, approvedBinding)) {
    throw new Error('approved receipt binding mismatch');
  }

  if (
    !preWriteInventory ||
    !finalInventory ||
    !releaseFieldInput ||
    !releaseMilestones ||
    preWriteInventory.projectId !== expectedProjectId ||
    finalInventory.projectId !== expectedProjectId ||
    releaseFieldInput.projectId !== expectedProjectId ||
    releaseMilestones.projectId !== expectedProjectId
  ) {
    throw new Error('Project release binding mismatch');
  }

  const plan = planObjectDiff(approvedBinding.repository, approvedObjects, objectInventory);
  const receipt = projectPartialWriteReceipt(approvedBinding, plan, evidence);
  if (
    receipt.firstUnresolved ||
    receipt.pending.length ||
    receipt.remaining.length ||
    receipt.verified.length !== plan.length
  ) {
    throw new Error('incomplete readback');
  }

  const verifiedIssueIds = new Map<ObjectKey, string>();
  for (const item of receipt.verified) {
    if (item.key.startsWith('issue:')) {
      verifiedIssueIds.set(item.key, item.id);
    }
  }

  if (
    !isBoundedList(releaseFieldInput.itemIds, 10000) ||
    !isBoundedList(releaseFieldInput.assignments, 10000)
  ) {
    throw new Error('invalid or oversized release assignments');
  }

  const knownItemIds = new Set<string>();
  for (const itemId of releaseFieldInput.itemIds) {
    if (!validId(itemId) || knownItemIds.has(itemId)) {
      throw new Error('invalid or duplicate release item ID');
    }
    knownItemIds.add(itemId);
  }

  const assignedMilestoneByItem = new Map<string, string>();
  for (const assignment of releaseFieldInput.assignments) {
    if (
      !assignment ||
      !validId(assignment.itemId) ||
      !knownItemIds.has(assignment.itemId) ||
      assignedMilestoneByItem.has(assignment.itemId) ||
      !validId(assignment.milestoneId)
    ) {
      throw new Error('invalid or duplicate release assignment');
    }
    assignedMilestoneByItem.set(assignment.itemId, assignment.milestoneId);
  }
  if (assignedMilestoneByItem.size !== knownItemIds.size) {
    throw new Error('release assignment coverage mismatch');
  }

  if (!isBoundedList(approvedIssueMilestones, 10000)) {
    throw new Error('invalid or oversized approved issue milestones');
  }
  const approvedMilestoneByIssue = new Map<ObjectKey, string>();
  for (const entry of approvedIssueMilestones) {
    if (!entry) throw new Error('invalid approved issue milestone');
    if (!sameBinding(entry.binding, approvedBinding)) {
      throw new Error('approved issue milestone binding mismatch');
    }
    if (!validId(entry.issueKey) || !verifiedIssueIds.has(entry.issueKey)) {
      throw new Error('approved issue milestone references unknown issue');
    }
    if (approvedMilestoneByIssue.has(entry.issueKey)) {
      throw new Error('duplicate approved issue milestone');
    }
    if (!validId(entry.milestoneId)) {
      throw new Error('invalid approved milestone ID');
    }
    approvedMilestoneByIssue.set(entry.issueKey, entry.milestoneId);
  }
  if (approvedMilestoneByIssue.size !== verifiedIssueIds.size) {
    throw new Error('approved issue milestone coverage mismatch');
  }

  if (!isBoundedList(issueMilestoneReadbacks, 10000)) {
    throw new Error('invalid or oversized issue milestone readbacks');
  }
  const seenIssueKeys = new Set<ObjectKey>();
  const seenIssueIds = new Set<string>();
  const seenItemIds = new Set<string>();

  for (const observation of issueMilestoneReadbacks) {
    if (!observation) throw new Error('invalid issue milestone observation');
    if (!sameBinding(observation.binding, approvedBinding)) {
      throw new Error('issue milestone observation binding mismatch');
    }
    if (observation.projectId !== expectedProjectId) {
      throw new Error('issue milestone observation Project mismatch');
    }
    if (
      !validId(observation.issueKey) ||
      !validId(observation.issueReadbackId) ||
      !validId(observation.itemId) ||
      !validId(observation.milestoneId)
    ) {
      throw new Error('invalid issue milestone observation identity');
    }
    const expectedIssueId = verifiedIssueIds.get(observation.issueKey);
    if (!expectedIssueId) {
      throw new Error('issue milestone observation references unknown issue');
    }
    if (seenIssueKeys.has(observation.issueKey)) {
      throw new Error('duplicate issue milestone observation key');
    }
    if (seenIssueIds.has(observation.issueReadbackId)) {
      throw new Error('duplicate issue milestone observation readback ID');
    }
    if (seenItemIds.has(observation.itemId)) {
      throw new Error('duplicate issue milestone observation item ID');
    }
    if (observation.issueReadbackId !== expectedIssueId) {
      throw new Error('issue milestone readback identity mismatch');
    }
    const assignedMilestoneId = assignedMilestoneByItem.get(observation.itemId);
    if (!assignedMilestoneId) {
      throw new Error('issue milestone observation references unknown release item');
    }
    const approvedMilestoneId = approvedMilestoneByIssue.get(observation.issueKey);
    if (
      observation.milestoneId !== approvedMilestoneId ||
      observation.milestoneId !== assignedMilestoneId
    ) {
      throw new Error('issue milestone mismatch');
    }
    seenIssueKeys.add(observation.issueKey);
    seenIssueIds.add(observation.issueReadbackId);
    seenItemIds.add(observation.itemId);
  }

  if (seenIssueKeys.size !== verifiedIssueIds.size) {
    throw new Error('issue milestone observation coverage mismatch');
  }
  if (seenItemIds.size !== assignedMilestoneByItem.size) {
    throw new Error('release assignment observation coverage mismatch');
  }

  if (!isBoundedList(releaseFieldObservations, 10000)) {
    throw new Error('invalid or oversized Release field observations');
  }
  for (const observation of releaseFieldObservations) {
    if (!observation || observation.projectId !== expectedProjectId) {
      throw new Error('Release field observation Project mismatch');
    }
  }

  const releaseReadback = comparePlannerReleaseReadback(
    releaseFieldInput,
    releaseMilestones,
    finalInventory,
    releaseFieldObservations,
  );
  if (
    !releaseReadback.complete ||
    releaseReadback.missing.length > 0 ||
    releaseReadback.mismatches.length > 0 ||
    releaseReadback.verified.length !== assignedMilestoneByItem.size
  ) {
    throw new Error('incomplete or mismatched Release field readback');
  }

  return renderProjectViewPreservedReceiptComment({
    ...receiptInput,
    inventory: finalInventory,
  });
}
