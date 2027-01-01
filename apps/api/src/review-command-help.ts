import { createHash } from 'node:crypto';
import { REVIEW_COMMAND_HELP } from '@ctr/core';
import { authorizeReviewCommand, type CommandContext } from './review-command-authorization.js';

type Scope = Omit<CommandContext, 'verified'>;
type HelpContext = CommandContext &
  Readonly<{
    reviewCommandAttempt: boolean;
    commentId: number;
  }>;
type Target = Scope & Readonly<{ commentId: number }>;
type HelpAuthorizationRequest = Target & Readonly<{ deliveryId: string }>;
type WriterRequest = HelpAuthorizationRequest & Readonly<{ body: typeof REVIEW_COMMAND_HELP }>;
type AuthorizationDependencies = Parameters<typeof authorizeReviewCommand>[2];
type Dependencies = Readonly<{
  authorization: AuthorizationDependencies;
  authorizeReply: (request: HelpAuthorizationRequest) => Promise<boolean>;
  write: (request: WriterRequest) => Promise<void>;
}>;
type Result =
  | Readonly<{ status: 'ignored' | 'denied' | 'unavailable' | 'written' }>
  | Awaited<ReturnType<typeof authorizeReviewCommand>>;

function validContext(context: HelpContext): boolean {
  return (
    context.verified === true &&
    context.reviewCommandAttempt === true &&
    [context.actorId, context.repositoryId, context.pullRequest, context.commentId].every(
      (id) => Number.isSafeInteger(id) && id > 0,
    ) &&
    typeof context.head === 'string' &&
    /^[0-9a-f]{40}$/.test(context.head)
  );
}

function deliveryIdentity(target: Target): string {
  const canonical = [
    target.actorId,
    target.repositoryId,
    target.pullRequest,
    target.head,
    target.commentId,
  ].join(':');
  return `review-command-help:${createHash('sha256').update(canonical).digest('hex')}`;
}

/** Sends constant help only for a trusted, classified comment after audit and live reply authorization. */
export async function deliverReviewCommandHelp(
  input: unknown,
  context: HelpContext,
  dependencies: Dependencies,
): Promise<Result> {
  if (!validContext(context)) return { status: 'ignored' };

  const authorization = await authorizeReviewCommand(input, context, dependencies.authorization);
  if (authorization.status !== 'help') return authorization;

  const target: Target = Object.freeze({
    actorId: context.actorId,
    repositoryId: context.repositoryId,
    pullRequest: context.pullRequest,
    head: context.head,
    commentId: context.commentId,
  });
  const deliveryId = deliveryIdentity(target);
  try {
    if (!(await dependencies.authorizeReply(Object.freeze({ ...target, deliveryId })))) {
      return { status: 'denied' };
    }
  } catch {
    return { status: 'unavailable' };
  }

  try {
    await dependencies.write(Object.freeze({ ...target, deliveryId, body: REVIEW_COMMAND_HELP }));
    return { status: 'written' };
  } catch {
    // Completion may be uncertain. A retry uses the same deliveryId for writer deduplication.
    return { status: 'unavailable' };
  }
}
