import {
  CapturedFeedbackSignalSchema,
  type CapturedFeedbackSignal,
  type REVIEW_COMMAND_HELP,
} from '@ctr/core';
import { authorizeReviewCommand, type CommandContext } from './review-command-authorization.js';

type AuthorizationDeps = Parameters<typeof authorizeReviewCommand>[2];

export type PublishedFindingBinding = Readonly<{
  actorId: number;
  repositoryId: number;
  pullRequest: number;
  head: string;
  findingId: string;
  reviewRunId: string;
}>;

export type DismissEventIdentity = Readonly<{
  idempotencyKey: string;
  occurredAt: string;
}>;

export type DismissFeedbackDependencies = AuthorizationDeps &
  Readonly<{
    record: (signal: CapturedFeedbackSignal) => Promise<void>;
  }>;

export type DismissFeedbackResult =
  | Readonly<{ status: 'recorded'; signal: CapturedFeedbackSignal }>
  | Readonly<{ status: 'help'; help: typeof REVIEW_COMMAND_HELP }>
  | Readonly<{ status: 'denied' | 'unavailable' | 'invalid_signal' }>;

function sameScope(
  left: Readonly<{ actorId: number; repositoryId: number; pullRequest: number; head: string }>,
  right: Readonly<{ actorId: number; repositoryId: number; pullRequest: number; head: string }>,
): boolean {
  return (
    left.actorId === right.actorId &&
    left.repositoryId === right.repositoryId &&
    left.pullRequest === right.pullRequest &&
    left.head === right.head
  );
}

/**
 * Offline composition linking `authorizeReviewCommand` to `CapturedFeedbackSignalSchema`.
 * Callers must supply a verified actor/repository/PR/head context, a trusted binding for
 * one published finding and review run, and a stable event identity for idempotent replay.
 */
export async function recordDismissFeedback(
  input: unknown,
  context: CommandContext,
  binding: PublishedFindingBinding,
  event: DismissEventIdentity,
  dependencies: DismissFeedbackDependencies,
): Promise<DismissFeedbackResult> {
  // Snapshot caller-supplied values before awaiting external permission, audit or sink ports.
  const contextSnapshot: CommandContext = Object.freeze({
    verified: context.verified,
    actorId: context.actorId,
    repositoryId: context.repositoryId,
    pullRequest: context.pullRequest,
    head: context.head,
  });
  const bindingSnapshot: PublishedFindingBinding = Object.freeze({
    actorId: binding.actorId,
    repositoryId: binding.repositoryId,
    pullRequest: binding.pullRequest,
    head: binding.head,
    findingId: binding.findingId,
    reviewRunId: binding.reviewRunId,
  });
  const eventSnapshot: DismissEventIdentity = Object.freeze({
    idempotencyKey: event.idempotencyKey,
    occurredAt: event.occurredAt,
  });

  if (!sameScope(contextSnapshot, bindingSnapshot)) {
    return { status: 'denied' };
  }

  const authorization = await authorizeReviewCommand(input, contextSnapshot, {
    lookup: dependencies.lookup,
    audit: dependencies.audit,
  });

  if (authorization.status === 'help') {
    return { status: 'help', help: authorization.help };
  }
  if (authorization.status !== 'authorized') {
    return { status: authorization.status };
  }
  if (authorization.command.kind !== 'dismiss') {
    return { status: 'denied' };
  }
  if (!sameScope(authorization.scope, bindingSnapshot)) {
    return { status: 'denied' };
  }

  const parsed = CapturedFeedbackSignalSchema.safeParse({
    findingId: bindingSnapshot.findingId,
    reviewRunId: bindingSnapshot.reviewRunId,
    kind: 'dismiss',
    source: 'command',
    actorType: 'user',
    actorId: `github:${authorization.scope.actorId}`,
    reason: authorization.command.reason,
    occurredAt: eventSnapshot.occurredAt,
    idempotencyKey: eventSnapshot.idempotencyKey,
  });
  if (!parsed.success) {
    return { status: 'invalid_signal' };
  }

  const signal = Object.freeze(parsed.data);
  try {
    await dependencies.record(signal);
  } catch {
    return { status: 'unavailable' };
  }
  return { status: 'recorded', signal };
}
