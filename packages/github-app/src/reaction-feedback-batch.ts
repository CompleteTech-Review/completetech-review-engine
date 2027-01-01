import type { CapturedFeedbackSignal } from '@ctr/core';
import {
  mapCommentReactions,
  type PublishedFindingIndex,
  type PublishedFindingRef,
} from './feedback-signals.js';

/** Default upper bound on pages accepted for a single comment reaction read. */
export const DEFAULT_MAX_REACTION_PAGES = 100;

/** Default upper bound on raw reaction observations accepted across all pages. */
export const DEFAULT_MAX_REACTION_OBSERVATIONS = 10_000;

const MAX_FINDING_REF_LENGTH = 200;

/**
 * Caller-verified binding between a single published GitHub pull request review
 * comment, the finding it carries, and the set of GitHub user ids whose reactions
 * may score. Captured before any page is consumed.
 */
export interface CommentReactionBinding {
  readonly commentId: number;
  readonly finding: PublishedFindingRef;
  readonly eligibleReactorIds: ReadonlySet<number>;
}

/**
 * One already-fetched page of reactions for a single published comment.
 * `nextCursor` is `null` only on the explicit final page of the read.
 */
export interface CommentReactionPage {
  readonly commentId: number;
  readonly reactions: unknown;
  readonly nextCursor: string | null;
}

export interface ReactionBatchLimits {
  readonly maxPages?: number;
  readonly maxReactions?: number;
}

export interface ReactionFeedbackBatchResult {
  readonly commentId: number;
  readonly finding: PublishedFindingRef;
  readonly pageCount: number;
  readonly complete: true;
  readonly signals: readonly CapturedFeedbackSignal[];
}

export type ReactionBatchReason =
  | 'binding'
  | 'eligible_reactors'
  | 'limits'
  | 'pages'
  | 'page'
  | 'scope_mismatch'
  | 'continuation'
  | 'repeated_continuation'
  | 'after_completion'
  | 'incomplete'
  | 'page_limit'
  | 'reaction_limit'
  | 'conflicting_duplicate';

export class ReactionBatchError extends Error {
  constructor(
    readonly reason: ReactionBatchReason,
    message?: string,
  ) {
    super(message ?? `Reaction feedback batch invalid: ${reason}`);
    this.name = 'ReactionBatchError';
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isRefString(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_FINDING_REF_LENGTH;
}

function captureBinding(binding: CommentReactionBinding): {
  commentId: number;
  finding: PublishedFindingRef;
  index: PublishedFindingIndex;
  eligibleReactorIds: ReadonlySet<number>;
} {
  if (!isObject(binding)) throw new ReactionBatchError('binding');
  const commentId = binding.commentId;
  if (!isPositiveSafeInt(commentId)) throw new ReactionBatchError('binding');

  const findingInput = binding.finding;
  if (!isObject(findingInput)) throw new ReactionBatchError('binding');
  const { findingId, reviewRunId } = findingInput;
  if (!isRefString(findingId) || !isRefString(reviewRunId)) {
    throw new ReactionBatchError('binding');
  }

  const eligibleInput = binding.eligibleReactorIds;
  if (!(eligibleInput instanceof Set)) {
    throw new ReactionBatchError('eligible_reactors');
  }
  const eligibleReactorIds = new Set<number>();
  for (const id of eligibleInput) {
    if (!isPositiveSafeInt(id)) {
      throw new ReactionBatchError('eligible_reactors');
    }
    eligibleReactorIds.add(id);
  }

  const finding: PublishedFindingRef = { findingId, reviewRunId };
  const index: PublishedFindingIndex = {
    comments: new Map([[commentId, finding]]),
    reviews: new Map(),
  };

  return { commentId, finding, index, eligibleReactorIds };
}

function captureLimits(limits: ReactionBatchLimits | undefined): {
  maxPages: number;
  maxReactions: number;
} {
  if (limits === undefined) {
    return {
      maxPages: DEFAULT_MAX_REACTION_PAGES,
      maxReactions: DEFAULT_MAX_REACTION_OBSERVATIONS,
    };
  }
  if (!isObject(limits)) throw new ReactionBatchError('limits');
  const maxPages = limits.maxPages === undefined ? DEFAULT_MAX_REACTION_PAGES : limits.maxPages;
  const maxReactions =
    limits.maxReactions === undefined ? DEFAULT_MAX_REACTION_OBSERVATIONS : limits.maxReactions;
  if (!isPositiveSafeInt(maxPages) || !isPositiveSafeInt(maxReactions)) {
    throw new ReactionBatchError('limits');
  }
  return { maxPages, maxReactions };
}

function sameSignal(a: CapturedFeedbackSignal, b: CapturedFeedbackSignal): boolean {
  return (
    a.findingId === b.findingId &&
    a.reviewRunId === b.reviewRunId &&
    a.kind === b.kind &&
    a.source === b.source &&
    a.actorType === b.actorType &&
    a.actorId === b.actorId &&
    a.reason === b.reason &&
    a.occurredAt === b.occurredAt &&
    a.idempotencyKey === b.idempotencyKey
  );
}

/**
 * Compose `mapCommentReactions` over a bounded sequence of already-fetched reaction
 * pages for a single published comment.
 *
 * The comment binding and eligible actor set are validated and copied before any page
 * is consumed. Every page must match the bound `commentId`, advance via unique
 * non-empty continuation cursors, and end with an explicit `nextCursor: null`.
 * Identical overlapping reactions are collapsed by `idempotencyKey`; conflicting
 * duplicates, malformed payloads, scope mismatches, repeated continuations, missing
 * completion, and bound overflows reject the entire read so partial data cannot be
 * mistaken for the current set.
 *
 * This helper does not poll GitHub, compute actor eligibility, emit withdrawals for
 * removed reactions, or write to the database.
 */
export function mapCommentReactionPages(
  binding: CommentReactionBinding,
  pages: Iterable<CommentReactionPage>,
  limits?: ReactionBatchLimits,
): ReactionFeedbackBatchResult {
  const captured = captureBinding(binding);
  const { maxPages, maxReactions } = captureLimits(limits);

  if (
    pages === null ||
    (typeof pages !== 'object' && typeof pages !== 'function') ||
    typeof pages[Symbol.iterator] !== 'function'
  ) {
    throw new ReactionBatchError('pages');
  }

  const seenCursors = new Set<string>();
  const signalsByKey = new Map<string, CapturedFeedbackSignal>();
  let pageCount = 0;
  let reactionCount = 0;
  let completed = false;

  for (const page of pages) {
    if (completed) {
      throw new ReactionBatchError('after_completion');
    }
    pageCount += 1;
    if (pageCount > maxPages) {
      throw new ReactionBatchError('page_limit');
    }
    if (!isObject(page)) {
      throw new ReactionBatchError('page');
    }
    if (page.commentId !== captured.commentId) {
      throw new ReactionBatchError('scope_mismatch');
    }

    const { nextCursor } = page;
    if (nextCursor === null) {
      completed = true;
    } else if (
      typeof nextCursor !== 'string' ||
      nextCursor.length === 0 ||
      nextCursor.trim() !== nextCursor
    ) {
      throw new ReactionBatchError('continuation');
    } else if (seenCursors.has(nextCursor)) {
      throw new ReactionBatchError('repeated_continuation');
    } else {
      seenCursors.add(nextCursor);
    }

    if (Array.isArray(page.reactions)) {
      reactionCount += page.reactions.length;
      if (reactionCount > maxReactions) {
        throw new ReactionBatchError('reaction_limit');
      }
    }

    const pageSignals = mapCommentReactions(
      page.commentId,
      page.reactions,
      captured.index,
      captured.eligibleReactorIds,
    );

    for (const signal of pageSignals) {
      if (
        signal.findingId !== captured.finding.findingId ||
        signal.reviewRunId !== captured.finding.reviewRunId
      ) {
        throw new ReactionBatchError('scope_mismatch');
      }
      const existing = signalsByKey.get(signal.idempotencyKey);
      if (existing === undefined) {
        signalsByKey.set(signal.idempotencyKey, signal);
      } else if (!sameSignal(existing, signal)) {
        throw new ReactionBatchError('conflicting_duplicate');
      }
    }
  }

  if (!completed) {
    throw new ReactionBatchError('incomplete');
  }

  return {
    commentId: captured.commentId,
    finding: {
      findingId: captured.finding.findingId,
      reviewRunId: captured.finding.reviewRunId,
    },
    pageCount,
    complete: true,
    signals: [...signalsByKey.values()],
  };
}
