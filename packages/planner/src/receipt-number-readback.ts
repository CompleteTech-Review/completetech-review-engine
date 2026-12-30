import { projectPartialWriteReceipt, type ReceiptBinding } from './partial-write-receipt.js';
import type { ObjectKey } from './plan-object-diff.js';
import {
  renderReceiptReadyReadbackComment,
  type ReceiptReadyReadbackInput,
} from './receipt-ready-readback.js';

export type IssueNumberObservation = Readonly<{
  binding: ReceiptBinding;
  key: ObjectKey;
  readbackId: string;
  number: number;
}>;

export type ReceiptNumberReadbackInput = Omit<ReceiptReadyReadbackInput, 'issueNumbers'> &
  Readonly<{
    issueNumberReadbacks: readonly IssueNumberObservation[];
  }>;

function sameBinding(a: ReceiptBinding | undefined, b: ReceiptBinding): boolean {
  return (
    Boolean(a) &&
    a!.repository === b.repository &&
    a!.session === b.session &&
    a!.version === b.version &&
    a!.digest === b.digest
  );
}

/**
 * Derive verified issue numbers from binding- and identity-matched readback observations
 * before delegating to renderReceiptReadyReadbackComment.
 */
export function renderReceiptNumberReadbackComment(input: ReceiptNumberReadbackInput): string {
  if (!input || !Array.isArray(input.issueNumberReadbacks)) {
    throw new Error('invalid issue number readback input');
  }

  const receipt = projectPartialWriteReceipt(input.binding, input.plan, input.evidence);
  if (
    receipt.firstUnresolved ||
    receipt.pending.length ||
    receipt.remaining.length ||
    receipt.verified.length !== input.plan.length
  ) {
    throw new Error('incomplete readback');
  }

  const verifiedIssueIds = new Map<ObjectKey, string>();
  for (const item of receipt.verified) {
    if (item.key.startsWith('issue:')) {
      verifiedIssueIds.set(item.key, item.id);
    }
  }

  const seenKeys = new Set<ObjectKey>();
  const seenNumbers = new Set<number>();
  const issueNumbers: Array<{ key: ObjectKey; number: number }> = [];

  for (const observation of input.issueNumberReadbacks) {
    if (!observation) {
      throw new Error('invalid issue number observation');
    }
    if (!sameBinding(observation.binding, input.binding)) {
      throw new Error('issue number binding mismatch');
    }
    const expectedId = verifiedIssueIds.get(observation.key);
    if (!expectedId || seenKeys.has(observation.key)) {
      throw new Error('invalid issue number observation');
    }
    if (
      typeof observation.readbackId !== 'string' ||
      observation.readbackId.length === 0 ||
      observation.readbackId.trim() !== observation.readbackId
    ) {
      throw new Error('invalid issue number readback identity');
    }
    if (observation.readbackId !== expectedId) {
      throw new Error('issue number readback identity mismatch');
    }
    if (!Number.isSafeInteger(observation.number) || observation.number <= 0) {
      throw new Error('invalid issue number');
    }
    if (seenNumbers.has(observation.number)) {
      throw new Error('duplicate issue number');
    }
    seenKeys.add(observation.key);
    seenNumbers.add(observation.number);
    issueNumbers.push({ key: observation.key, number: observation.number });
  }

  if (seenKeys.size !== verifiedIssueIds.size) {
    throw new Error('issue number coverage mismatch');
  }

  const { issueNumberReadbacks: _issueNumberReadbacks, ...readyInput } = input;
  return renderReceiptReadyReadbackComment({ ...readyInput, issueNumbers });
}
