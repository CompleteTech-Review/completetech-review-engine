import { parsePlannerCommand } from './contract.js';
import type { ReceiptBinding } from './partial-write-receipt.js';
import {
  decidePlannerApproval,
  type PlannerApprovalAuditRecord,
  type PlannerApprovalDecision,
  type PlannerApprovalPermission,
} from './planner-approval-decision.js';

export type PlannerDraftCommentRecord = Readonly<{
  binding: ReceiptBinding;
  commentId: string;
  plannerAuthorId: string;
  uncheckedBody: string;
  controlLabel: string;
}>;

export type PlannerApprovalGesture =
  | Readonly<{
      kind: 'command';
      repository: string;
      session: string;
      commentId: string;
      body: string;
    }>
  | Readonly<{
      kind: 'checkbox';
      repository: string;
      session: string;
      commentId: string;
      commentAuthorId: string;
      previousBody: string;
      observedBody: string;
    }>;

export type PlannerApprovalControlRejectionReason =
  | 'invalid_registration'
  | 'invalid_gesture'
  | 'invalid_command'
  | 'scope_mismatch'
  | 'comment_mismatch'
  | 'untrusted_comment_author'
  | 'not_fresh_transition'
  | 'body_mismatch';

export type NormalizedPlannerApprovalRequest = Readonly<{
  status: 'normalized';
  gesture: 'command' | 'checkbox';
  commentId: string;
  binding: ReceiptBinding;
}>;

export type RejectedPlannerApprovalGesture = Readonly<{
  status: 'rejected';
  reason: PlannerApprovalControlRejectionReason;
}>;

export type PlannerApprovalNormalizationResult =
  NormalizedPlannerApprovalRequest | RejectedPlannerApprovalGesture;

export type PlannerApprovalControlDecision =
  | PlannerApprovalDecision
  | Readonly<{
      status: 'rejected';
      reason: PlannerApprovalControlRejectionReason;
      approval: null;
    }>;

export type NormalizePlannerApprovalInput = Readonly<{
  registeredComment: PlannerDraftCommentRecord;
  gesture: PlannerApprovalGesture;
}>;

export type DecidePlannerApprovalFromControlInput = Readonly<{
  actorId: string;
  registeredComment: PlannerDraftCommentRecord;
  gesture: PlannerApprovalGesture;
  currentBinding: ReceiptBinding;
  permission: PlannerApprovalPermission;
  recordAudit: (record: PlannerApprovalAuditRecord) => Promise<void>;
}>;

const maxBodyBytes = 64 * 1024;
const maxControlLabelLength = 256;

const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && value.length <= 256;

function validBinding(value: ReceiptBinding | null | undefined): value is ReceiptBinding {
  return (
    !!value &&
    validText(value.repository) &&
    validText(value.session) &&
    Number.isSafeInteger(value.version) &&
    value.version >= 0 &&
    /^[a-f0-9]{64}$/u.test(value.digest)
  );
}

function validControlLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    value.length <= maxControlLabelLength &&
    !/[\r\n]/u.test(value)
  );
}

function validBody(value: unknown): value is string {
  return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= maxBodyBytes;
}

function freezeBinding(binding: ReceiptBinding): ReceiptBinding {
  return Object.freeze({
    repository: binding.repository,
    session: binding.session,
    version: binding.version,
    digest: binding.digest,
  });
}

function reject(reason: PlannerApprovalControlRejectionReason): RejectedPlannerApprovalGesture {
  return Object.freeze({ status: 'rejected', reason });
}

/**
 * Find the single character offset of the space inside `- [ ] <label>` when the
 * designated line appears exactly once at column 0 in the body.
 */
function findUniqueControlOffset(body: string, controlLabel: string): number | null {
  const targetLine = `- [ ] ${controlLabel}`;
  const markOffset = 3; // index of ' ' in '- [ ] '
  let matchOffset: number | null = null;
  let cursor = 0;

  while (cursor <= body.length) {
    const newlineIndex = body.indexOf('\n', cursor);
    const lineEnd = newlineIndex === -1 ? body.length : newlineIndex;
    const rawLine = body.slice(cursor, lineEnd);
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    if (line === targetLine) {
      if (matchOffset !== null) return null;
      matchOffset = cursor + markOffset;
    }

    if (newlineIndex === -1) break;
    cursor = newlineIndex + 1;
  }

  return matchOffset;
}

function isCheckedVariant(candidate: string, base: string, offset: number): boolean {
  if (candidate.length !== base.length) return false;
  const mark = candidate[offset];
  if (mark !== 'x' && mark !== 'X') return false;
  return (
    candidate.slice(0, offset) === base.slice(0, offset) &&
    candidate.slice(offset + 1) === base.slice(offset + 1)
  );
}

/**
 * Normalize either `/approve-plan <version> <digest>` or an exact unchecked-to-checked
 * transition on a registered planner-owned draft comment into a bound request.
 * Pure and offline: performs no GitHub calls, no writes and no audit side effects.
 */
export function normalizePlannerApprovalGesture(
  input: NormalizePlannerApprovalInput,
): PlannerApprovalNormalizationResult {
  const registered = input?.registeredComment;
  const gesture = input?.gesture;

  if (
    !registered ||
    !validBinding(registered.binding) ||
    !validText(registered.commentId) ||
    !validText(registered.plannerAuthorId) ||
    !validBody(registered.uncheckedBody) ||
    !validControlLabel(registered.controlLabel)
  ) {
    return reject('invalid_registration');
  }

  const controlOffset = findUniqueControlOffset(registered.uncheckedBody, registered.controlLabel);
  if (controlOffset === null) {
    return reject('invalid_registration');
  }

  if (!gesture || typeof gesture !== 'object') {
    return reject('invalid_gesture');
  }

  if (!validText(gesture.repository) || !validText(gesture.session)) {
    return reject('invalid_gesture');
  }

  if (
    gesture.repository !== registered.binding.repository ||
    gesture.session !== registered.binding.session
  ) {
    return reject('scope_mismatch');
  }

  if (!validText(gesture.commentId)) {
    return reject('invalid_gesture');
  }

  if (gesture.kind === 'command') {
    if (typeof gesture.body !== 'string') return reject('invalid_command');
    const parsed = parsePlannerCommand(gesture.body);
    if (parsed.kind !== 'approve_preview') return reject('invalid_command');
    return Object.freeze({
      status: 'normalized',
      gesture: 'command',
      commentId: gesture.commentId,
      binding: Object.freeze({
        repository: gesture.repository,
        session: gesture.session,
        version: parsed.version,
        digest: parsed.hash,
      }),
    });
  }

  if (gesture.kind === 'checkbox') {
    if (gesture.commentId !== registered.commentId) {
      return reject('comment_mismatch');
    }
    if (!validText(gesture.commentAuthorId)) {
      return reject('untrusted_comment_author');
    }
    if (gesture.commentAuthorId !== registered.plannerAuthorId) {
      return reject('untrusted_comment_author');
    }
    if (!validBody(gesture.previousBody) || !validBody(gesture.observedBody)) {
      return reject('body_mismatch');
    }
    if (
      isCheckedVariant(gesture.previousBody, registered.uncheckedBody, controlOffset) ||
      gesture.observedBody === registered.uncheckedBody
    ) {
      return reject('not_fresh_transition');
    }
    if (gesture.previousBody !== registered.uncheckedBody) {
      return reject('body_mismatch');
    }
    if (!isCheckedVariant(gesture.observedBody, registered.uncheckedBody, controlOffset)) {
      return reject('body_mismatch');
    }
    return Object.freeze({
      status: 'normalized',
      gesture: 'checkbox',
      commentId: registered.commentId,
      binding: freezeBinding(registered.binding),
    });
  }

  return reject('invalid_gesture');
}

/**
 * Internal offline helper that normalizes an approval gesture and forwards valid
 * bound requests to `decidePlannerApproval`. Rejected gestures never reach the
 * shared decision helper or trigger audit writes.
 */
export async function decidePlannerApprovalFromControl(
  input: DecidePlannerApprovalFromControlInput,
): Promise<PlannerApprovalControlDecision> {
  const normalized = normalizePlannerApprovalGesture({
    registeredComment: input.registeredComment,
    gesture: input.gesture,
  });
  if (normalized.status === 'rejected') {
    return Object.freeze({
      status: 'rejected',
      reason: normalized.reason,
      approval: null,
    });
  }
  return decidePlannerApproval({
    actorId: input.actorId,
    requestedBinding: normalized.binding,
    currentBinding: input.currentBinding,
    permission: input.permission,
    recordAudit: input.recordAudit,
  });
}
