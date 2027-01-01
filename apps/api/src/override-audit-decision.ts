import { authorizeReviewCommand, type CommandContext } from './review-command-authorization.js';

type Scope = Readonly<Pick<CommandContext, 'actorId' | 'repositoryId' | 'pullRequest' | 'head'>>;
export type OverrideTargetEvidence = Scope &
  Readonly<{
    reviewId: string;
    state: 'incomplete' | 'blocking' | 'non_blocking';
    failClosed: boolean;
  }>;
export type OverrideAuditRecord = Scope &
  Readonly<{
    actorId: number;
    reviewId: string;
    reason: string;
    requestId: string;
  }>;
type Dependencies = Readonly<{
  lookup: Parameters<typeof authorizeReviewCommand>[2]['lookup'];
  audit: Parameters<typeof authorizeReviewCommand>[2]['audit'];
  target: (scope: Scope) => Promise<OverrideTargetEvidence | null>;
  currentBinding: (scope: Scope) => Promise<Scope | null>;
  restrictedAudit: (record: OverrideAuditRecord) => Promise<'recorded' | 'duplicate' | 'conflict'>;
}>;
type Result =
  | Readonly<{ status: 'exception'; reviewId: string; scope: Scope; requestId: string }>
  | Readonly<{ status: 'help'; help: string }>
  | Readonly<{ status: 'denied' | 'unavailable' }>;

function sameScope(left: Scope | null, right: Scope): boolean {
  return (
    !!left &&
    left.actorId === right.actorId &&
    left.repositoryId === right.repositoryId &&
    left.pullRequest === right.pullRequest &&
    left.head === right.head
  );
}

function validTarget(target: OverrideTargetEvidence, scope: Scope): boolean {
  return (
    sameScope(target, scope) &&
    target.reviewId.length > 0 &&
    target.state === 'incomplete' &&
    target.failClosed === true
  );
}

/** Authorize and durably record an exception for one fail-closed incomplete review. */
export async function authorizeOverrideAuditDecision(
  input: unknown,
  context: CommandContext,
  requestId: string,
  dependencies: Dependencies,
): Promise<Result> {
  if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 200)
    return { status: 'denied' };

  const authorization = await authorizeReviewCommand(input, context, {
    lookup: dependencies.lookup,
    audit: dependencies.audit,
  });
  if (authorization.status === 'help') return { status: 'help', help: authorization.help };
  if (authorization.status !== 'authorized' || authorization.command.kind !== 'override')
    return authorization.status === 'unavailable'
      ? { status: 'unavailable' }
      : { status: 'denied' };

  const { scope, command } = authorization;
  let target: OverrideTargetEvidence | null;
  try {
    target = await dependencies.target(scope);
  } catch {
    return { status: 'unavailable' };
  }
  if (!target) return { status: 'unavailable' };
  if (!validTarget(target, scope)) return { status: 'denied' };

  const record: OverrideAuditRecord = Object.freeze({
    actorId: scope.actorId,
    repositoryId: scope.repositoryId,
    pullRequest: scope.pullRequest,
    head: scope.head,
    reviewId: target.reviewId,
    reason: command.reason,
    requestId,
  });
  let persisted: 'recorded' | 'duplicate' | 'conflict';
  try {
    persisted = await dependencies.restrictedAudit(record);
  } catch {
    return { status: 'unavailable' };
  }
  if (persisted === 'conflict') return { status: 'denied' };

  try {
    if (!sameScope(await dependencies.currentBinding(scope), scope)) return { status: 'denied' };
  } catch {
    return { status: 'unavailable' };
  }
  return Object.freeze({ status: 'exception', reviewId: target.reviewId, scope, requestId });
}
