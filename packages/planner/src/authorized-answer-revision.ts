import {
  reviseDraftFromAnswer,
  type AnswerDraftRevision,
  type AnswerDraftRevisionInput,
} from './answer-draft-revision.js';
import { isLiveWritePermission } from './contract.js';

export type AnswerRevisionPermission =
  | Readonly<{
      status: 'available';
      actorId: string;
      repository: string;
      permission: unknown;
      observedAtMs: number;
    }>
  | Readonly<{ status: 'unavailable' }>;

export type AnswerRevisionAuditRecord = Readonly<{
  actorId: string;
  issueId: string | null;
  repository: string | null;
  sessionKey: string | null;
  answerRef: string | null;
  permission: Readonly<{
    status: 'available' | 'unavailable';
    actorId: string | null;
    repository: string | null;
    permission: string | null;
    observedAtMs: number | null;
  }>;
  outcome: 'allowed' | 'denied';
}>;

export type AuthorizedAnswerRevision =
  | Readonly<{ status: 'revised'; revision: AnswerDraftRevision }>
  | Readonly<{ status: 'denied' | 'unavailable'; revision: null }>;

export type AuthorizedAnswerRevisionInput = Readonly<{
  issueId: string;
  repository: string;
  issueAuthorId: string;
  actorId: string;
  answerIssueId: string;
  answerActorId: string;
  revisionInput: AnswerDraftRevisionInput;
  readPermission: (request: Readonly<{ actorId: string; repository: string }>) => Promise<AnswerRevisionPermission>;
  recordAudit: (record: AnswerRevisionAuditRecord) => Promise<void>;
}>;

const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && value.length <= 256;
const permissionName = (value: unknown): string | null =>
  value === 'read' ||
  value === 'triage' ||
  value === 'write' ||
  value === 'maintain' ||
  value === 'admin'
    ? value
    : null;

/** Authorize, audit, then build an offline immutable revision from a trusted issue answer. */
export async function reviseDraftFromAuthorizedAnswer(
  input: AuthorizedAnswerRevisionInput,
): Promise<AuthorizedAnswerRevision> {
  const issueId = validText(input?.issueId) ? input.issueId : '';
  const repository = validText(input?.repository) ? input.repository : '';
  const authorId = validText(input?.issueAuthorId) ? input.issueAuthorId : '';
  const actorId = validText(input?.actorId) ? input.actorId : '';
  const answer = input?.revisionInput?.answer;
  const sessionKey = validText(answer?.sessionKey) ? answer.sessionKey : '';
  const answerRef = validText(answer?.ref) ? answer.ref : '';
  let permission: AnswerRevisionPermission = { status: 'unavailable' };

  if (actorId && repository && typeof input.readPermission === 'function') {
    try {
      permission = await input.readPermission({ actorId, repository });
    } catch {
      permission = { status: 'unavailable' };
    }
  }

  const permissionMatches =
    permission?.status === 'available' &&
    permission.actorId === actorId &&
    permission.repository === repository &&
    Number.isSafeInteger(permission.observedAtMs) &&
    permission.observedAtMs >= 0;
  const allowed =
    issueId.length > 0 &&
    repository.length > 0 &&
    authorId.length > 0 &&
    actorId.length > 0 &&
    input.answerIssueId === issueId &&
    input.answerActorId === actorId &&
    validText(sessionKey) &&
    validText(answerRef) &&
    (actorId === authorId ||
      (permission?.status === 'available' &&
        permissionMatches &&
        isLiveWritePermission(permission.permission)));
  const audit: AnswerRevisionAuditRecord = Object.freeze({
    actorId: actorId || 'unknown',
    issueId: issueId || null,
    repository: repository || null,
    sessionKey: sessionKey || null,
    answerRef: answerRef || null,
    permission: Object.freeze({
      status: permission?.status === 'available' ? 'available' : 'unavailable',
      actorId: permission?.status === 'available' && validText(permission.actorId) ? permission.actorId : null,
      repository: permission?.status === 'available' && validText(permission.repository) ? permission.repository : null,
      permission:
        permission?.status === 'available' ? permissionName(permission.permission) : null,
      observedAtMs: permission?.status === 'available' && Number.isSafeInteger(permission.observedAtMs) ? permission.observedAtMs : null,
    }),
    outcome: allowed ? 'allowed' : 'denied',
  });
  try {
    await input.recordAudit(audit);
  } catch {
    return Object.freeze({ status: 'unavailable', revision: null });
  }
  if (!allowed) return Object.freeze({ status: 'denied', revision: null });

  try {
    const revision = reviseDraftFromAnswer(input.revisionInput);
    return Object.freeze({ status: 'revised', revision });
  } catch {
    return Object.freeze({ status: 'denied', revision: null });
  }
}
