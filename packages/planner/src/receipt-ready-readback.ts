import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
} from './partial-write-receipt.js';
import { renderVerifiedReceiptComment, type CommentInput } from './verified-receipt-comment.js';
import type { ObjectKey } from './plan-object-diff.js';
import { calculatePlanTriage, type ProposedItem } from './plan-triage.js';

export type IssueReadinessObservation = Readonly<{
  binding: ReceiptBinding;
  key: ObjectKey;
  readbackId: string;
  readiness: ProposedItem['readiness'];
}>;

export type ReceiptReadyReadbackInput = Omit<CommentInput, 'ready'> &
  Readonly<{
    triage: readonly ProposedItem[];
    readiness: readonly IssueReadinessObservation[];
  }>;

function sameBinding(a: ReceiptBinding, b: ReceiptBinding): boolean {
  return (
    a.repository === b.repository &&
    a.session === b.session &&
    a.version === b.version &&
    a.digest === b.digest
  );
}

/** Derive the renderer's ready count from exact, binding and identity matched issue observations. */
export function renderReceiptReadyReadbackComment(input: ReceiptReadyReadbackInput): string {
  if (!Array.isArray(input.triage) || !Array.isArray(input.readiness))
    throw new Error('invalid readiness input');

  const receipt = projectPartialWriteReceipt(input.binding, input.plan, input.evidence);
  if (
    receipt.firstUnresolved ||
    receipt.pending.length ||
    receipt.remaining.length ||
    receipt.verified.length !== input.plan.length
  )
    throw new Error('incomplete readback');

  const issueIdentities = receipt.verified.filter((item) => item.key.startsWith('issue:'));
  const issueKeys = new Set<string>(issueIdentities.map(({ key }) => key));
  const triage = calculatePlanTriage(input.triage);
  const triageByKey = new Map<string, ProposedItem>();
  for (const item of triage.items) {
    if (!item.key.startsWith('issue:') || !issueKeys.has(item.key) || triageByKey.has(item.key))
      throw new Error('triage issue coverage mismatch');
    triageByKey.set(item.key, item);
  }
  if (triageByKey.size !== issueKeys.size) throw new Error('triage issue coverage mismatch');

  const observed = new Map<ObjectKey, IssueReadinessObservation>();
  for (const observation of input.readiness) {
    if (
      !observation ||
      !sameBinding(observation.binding, input.binding) ||
      !issueKeys.has(observation.key) ||
      observed.has(observation.key) ||
      typeof observation.readbackId !== 'string' ||
      observation.readbackId.length === 0
    )
      throw new Error('invalid readiness observation');
    const identity = issueIdentities.find(({ key }) => key === observation.key);
    const proposed = triageByKey.get(observation.key);
    if (
      !identity ||
      observation.readbackId !== identity.id ||
      !proposed ||
      observation.readiness !== proposed.readiness
    )
      throw new Error('stale readiness observation');
    observed.set(observation.key, observation);
  }
  if (observed.size !== issueKeys.size) throw new Error('readiness issue coverage mismatch');

  const ready = [...observed.values()].filter(({ readiness }) => readiness === 'Ready').length;
  return renderVerifiedReceiptComment({ ...input, ready });
}
