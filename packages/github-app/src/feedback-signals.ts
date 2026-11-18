import {
  CapturedFeedbackSignalSchema,
  type CapturedFeedbackKind,
  type CapturedFeedbackSignal,
  type FeedbackSource,
} from '@ctr/core';

/** The finding a published GitHub object (inline comment or review) belongs to. */
export interface PublishedFindingRef {
  readonly findingId: string;
  readonly reviewRunId: string;
}

/**
 * What this installation published, keyed by GitHub ids. Only objects in this index
 * produce signals; feedback on anything else is not ours and is ignored.
 */
export interface PublishedFindingIndex {
  readonly comments: ReadonlyMap<number, PublishedFindingRef>;
  readonly reviews: ReadonlyMap<number, readonly PublishedFindingRef[]>;
}

export class FeedbackPayloadError extends Error {
  constructor(readonly reason: string) {
    super(`GitHub feedback payload invalid: ${reason}`);
    this.name = 'FeedbackPayloadError';
  }
}

type Json = Record<string, unknown>;

function object(value: unknown, reason: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FeedbackPayloadError(reason);
  }
  return value as Json;
}

function githubId(value: unknown, reason: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new FeedbackPayloadError(reason);
  }
  return value;
}

interface Actor {
  readonly id: number;
  readonly bot: boolean;
  readonly unattributed: boolean;
}

function actor(value: unknown, reason: string): Actor {
  const user = object(value, reason);
  const type = user['type'];
  if (type !== 'User' && type !== 'Bot') throw new FeedbackPayloadError(reason);
  return {
    id: githubId(user['id'], reason),
    bot: type === 'Bot',
    // GitHub's reserved ghost account does not identify the person behind an event.
    unattributed: user['login'] === 'ghost',
  };
}

/**
 * An event's user, or undefined when GitHub cannot attribute it: the REST and webhook
 * schemas make users nullable and list account types other than User and Bot (for
 * example Mannequin). Such events produce no signal; a structurally malformed user
 * still fails with the given reason. Reactions and webhook senders share this rule.
 */
function attributableActor(value: unknown, reason: string): Actor | undefined {
  if (value === null) return undefined;
  const user = object(value, reason);
  const type = user['type'];
  if (typeof type !== 'string') throw new FeedbackPayloadError(reason);
  if (type !== 'User' && type !== 'Bot') return undefined;
  return actor(user, reason);
}

function signal(
  ref: PublishedFindingRef,
  kind: CapturedFeedbackKind,
  source: FeedbackSource,
  who: Actor,
  occurredAt: string,
  idempotencyKey: string,
): CapturedFeedbackSignal {
  const parsed = CapturedFeedbackSignalSchema.safeParse({
    findingId: ref.findingId,
    reviewRunId: ref.reviewRunId,
    kind,
    source,
    actorType: 'user',
    actorId: `github:${who.id}`,
    occurredAt,
    idempotencyKey,
  });
  // Callers classify malformed payloads by FeedbackPayloadError; never leak a ZodError.
  if (!parsed.success) throw new FeedbackPayloadError('signal');
  return parsed.data;
}

export interface GitHubFeedbackDelivery {
  readonly event: string;
  readonly deliveryId: string;
  /**
   * When the delivery was received; thread events carry no event timestamp. A GitHub
   * redelivery reuses the delivery GUID with a later receive time, so the mapped
   * signals share an idempotency key and differ only in `occurredAt`; precision
   * scoring treats those as one signal at the earliest time.
   *
   * This is receipt time, not event time. Reactions and applied suggestions carry
   * GitHub's event time instead, so ordering across sources (and resolve/reopen
   * ordering under delayed, manually redelivered or out-of-order deliveries) is
   * approximate; "earliest time" only helps when the first delivery was captured.
   * A trusted event time (for example from a thread query) remains #782 work.
   */
  readonly receivedAt: string;
  readonly payload: unknown;
}

/**
 * Map one verified webhook delivery to feedback signals:
 * - `pull_request_review_thread` resolved/unresolved on a thread rooted at one of our
 *   inline comments -> `resolve` / `reopen`;
 * - `pull_request_review` dismissed on one of our reviews -> `override` for each finding
 *   the review carried (the developer set aside the review's verdict).
 * Bot or ghost senders, other events and objects we did not publish yield no signals.
 */
export function mapGitHubFeedbackDelivery(
  delivery: GitHubFeedbackDelivery,
  index: PublishedFindingIndex,
): CapturedFeedbackSignal[] {
  if (!delivery.deliveryId) throw new FeedbackPayloadError('delivery_id');
  const payload = object(delivery.payload, 'payload');
  const action = payload['action'];
  if (delivery.event === 'pull_request_review_thread') {
    if (action !== 'resolved' && action !== 'unresolved') return [];
    const sender = attributableActor(payload['sender'], 'sender');
    if (!sender || sender.bot || sender.unattributed) return [];
    const thread = object(payload['thread'], 'thread');
    const comments = thread['comments'];
    if (!Array.isArray(comments) || comments.length === 0) {
      throw new FeedbackPayloadError('thread_comments');
    }
    const roots = comments
      .map((comment) => object(comment, 'thread_comment'))
      .filter((comment) => comment['in_reply_to_id'] === undefined);
    // Never attribute feedback by whichever ambiguous root happened to arrive first.
    if (roots.length !== 1) throw new FeedbackPayloadError('thread_root');
    const root = roots[0]!;
    const ref = index.comments.get(githubId(root['id'], 'thread_root_id'));
    if (ref === undefined) return [];
    const kind = action === 'resolved' ? 'resolve' : 'reopen';
    return [
      signal(
        ref,
        kind,
        'github_review_thread',
        sender,
        delivery.receivedAt,
        `github:delivery:${delivery.deliveryId}:${ref.findingId}`,
      ),
    ];
  }
  if (delivery.event === 'pull_request_review') {
    if (action !== 'dismissed') return [];
    const sender = attributableActor(payload['sender'], 'sender');
    if (!sender || sender.bot || sender.unattributed) return [];
    const review = object(payload['review'], 'review');
    const refs = index.reviews.get(githubId(review['id'], 'review_id')) ?? [];
    return refs.map((ref) =>
      signal(
        ref,
        'override',
        'github_review',
        sender,
        delivery.receivedAt,
        `github:delivery:${delivery.deliveryId}:${ref.findingId}`,
      ),
    );
  }
  return [];
}

const REACTION_KIND: Readonly<Record<string, CapturedFeedbackKind | undefined>> = Object.freeze({
  '+1': 'thumbs_up',
  heart: 'thumbs_up',
  hooray: 'thumbs_up',
  rocket: 'thumbs_up',
  '-1': 'thumbs_down',
  confused: 'thumbs_down',
});

/**
 * GitHub sends no webhook for reactions, so they are read from the REST listing
 * `GET /repos/{owner}/{repo}/pulls/comments/{comment_id}/reactions`. `laugh` and
 * `eyes` carry no verdict and bot, ghost and unattributable (null user or a
 * non-User/Bot account type) reactions are ignored without discarding the listing.
 *
 * The result is a snapshot of the reactions present now. A reaction removed since an
 * earlier poll is simply absent; this function cannot emit a withdrawal for it. The
 * caller may replace a comment's in-memory observation/projection with this result.
 * Persisted `feedback_signals` rows are append-only and cannot be replaced or deleted.
 * Durable withdrawal events and their precision projection require a separate
 * persistence contract; appending snapshots alone retains withdrawn verdicts.
 *
 * Reactions need only read access, so on a public repository any signed-in user can
 * react. `eligibleReactorIds` is the caller's trusted set of GitHub user ids whose
 * reactions may score (for example the PR author and collaborators verified with a
 * permission check); every other reactor is skipped. Deriving that set is #782 work.
 */
export function mapCommentReactions(
  commentId: number,
  reactions: unknown,
  index: PublishedFindingIndex,
  eligibleReactorIds: ReadonlySet<number>,
): CapturedFeedbackSignal[] {
  if (!(eligibleReactorIds instanceof Set)) throw new FeedbackPayloadError('eligible_reactors');
  const ref = index.comments.get(githubId(commentId, 'comment_id'));
  if (ref === undefined) return [];
  if (!Array.isArray(reactions)) throw new FeedbackPayloadError('reactions');
  const signals: CapturedFeedbackSignal[] = [];
  for (const value of reactions) {
    const reaction = object(value, 'reaction');
    const who = attributableActor(reaction['user'], 'reaction_user');
    const content = reaction['content'];
    const kind =
      typeof content === 'string' && Object.hasOwn(REACTION_KIND, content)
        ? REACTION_KIND[content]
        : undefined;
    if (who === undefined || who.bot || who.unattributed || kind === undefined) continue;
    // Anyone who can read the PR can react; only caller-vetted reactors may score.
    if (!eligibleReactorIds.has(who.id)) continue;
    const createdAt = reaction['created_at'];
    if (typeof createdAt !== 'string') throw new FeedbackPayloadError('reaction_created_at');
    const id = githubId(reaction['id'], 'reaction_id');
    signals.push(
      signal(
        ref,
        kind,
        'github_reaction',
        who,
        createdAt,
        `github:reaction:${id}:${ref.findingId}`,
      ),
    );
  }
  return signals;
}

const SUGGESTION_COMMENT_LIMIT = 65_536;

/**
 * Extract one unindented triple-backtick suggestion from bounded plain prose and
 * top-level fenced code blocks. Track enclosing GFM fence type/length so literal
 * examples cannot become acceptance evidence. Unsupported Markdown contexts fail closed.
 */
export function extractSuggestion(body: string): string | undefined {
  if (body.length > SUGGESTION_COMMENT_LIMIT) return undefined;
  const normalized = body.replace(/\r\n/g, '\n');
  if (normalized.includes('\r')) return undefined;
  let fence: { marker: string; length: number; actionable: boolean; lines: string[] } | undefined;
  let suggestion: string | undefined;
  for (const line of normalized.split('\n')) {
    if (fence !== undefined) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing?.[0] === fence.marker && closing.length >= fence.length) {
        if (fence.actionable) {
          if (suggestion !== undefined) return undefined;
          suggestion = fence.lines.join('\n');
        }
        fence = undefined;
      } else if (fence.actionable) fence.lines.push(line);
      continue;
    }
    const opening = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (opening !== null) {
      const indent = opening[1]!;
      const marks = opening[2]!;
      const info = opening[3]!;
      if (marks[0] === '`' && info.includes('`')) return undefined;
      const actionable = indent === '' && marks === '```' && /^suggestion[ \t]*$/.test(info);
      if (info.trim().startsWith('suggestion') && !actionable) return undefined;
      fence = { marker: marks[0]!, length: marks.length, actionable, lines: [] };
      continue;
    }
    // A whitespace-only line is a Markdown blank line, never indented code.
    if (/^[ \t]*$/.test(line)) continue;
    // Containers, HTML and inline-code spans need a full Markdown parser. They are
    // outside this conservative subset, including before/after an actionable fence.
    if (/^(?: {4,}|\t| {0,3}(?:>|[-+*][ \t]|[0-9]+[.)][ \t]))/.test(line) || /[`<]/.test(line))
      return undefined;
  }
  return fence === undefined ? suggestion : undefined;
}

export interface SuggestionObservation {
  readonly commentId: number;
  /** Body of our published inline comment. */
  readonly commentBody: string;
  /** 1-based first line of the suggestion's range in the file at the new commit. */
  readonly startLine: number;
  /** The lines the suggestion replaced, as reviewed. */
  readonly original: string;
  /** The file content at the pushed commit. */
  readonly fileAtCommit: string;
  /**
   * The contiguous replacement of the anchored range in the candidate commit's parent diff.
   * Omit when that diff does not establish a replacement at the anchor.
   */
  readonly change?: {
    /** 1-based first added line in the file at the candidate commit. */
    readonly startLine: number;
    /** Removed and added lines, joined by newlines. */
    readonly removed: string;
    readonly added: string;
  };
  readonly commit: {
    readonly sha: string;
    /** GitHub user id of the commit author; null when the author has no GitHub account. */
    readonly authorId: number | null;
    readonly authorIsBot: boolean;
    /**
     * Git committer time. This is committer-supplied metadata, not a GitHub-recorded
     * time: callers must clamp it to a trusted observation time (for example push or
     * webhook receipt time) before relying on cross-source ordering (#782).
     */
    readonly committedAt: string;
  };
}

/**
 * GitHub sends no "suggestion applied" event. A suggestion counts as applied when a
 * human-authored commit replaces the reviewed lines at the anchor with the suggested
 * text, as shown by its parent diff and the resulting file.
 *
 * Dormant for comments this system publishes today: the review publisher escapes
 * backticks in inline comment bodies, so they carry no suggestion block and this
 * returns no signal until the composer can emit suggestions (#782).
 */
export function mapAppliedSuggestion(
  observation: SuggestionObservation,
  index: PublishedFindingIndex,
): CapturedFeedbackSignal[] {
  const ref = index.comments.get(githubId(observation.commentId, 'comment_id'));
  // A commit author without a GitHub account cannot be attributed, like a bot or ghost.
  if (
    ref === undefined ||
    observation.commit.authorIsBot !== false ||
    observation.commit.authorId === null
  ) {
    return [];
  }
  if (!/^[0-9a-f]{40}$/.test(observation.commit.sha)) throw new FeedbackPayloadError('commit_sha');
  if (!Number.isSafeInteger(observation.startLine) || observation.startLine < 1) {
    throw new FeedbackPayloadError('start_line');
  }
  const suggestion = extractSuggestion(observation.commentBody);
  const { change } = observation;
  // An empty block deletes the range; deletions are not detected (a blank line at
  // startLine would otherwise look like an applied deletion).
  if (
    suggestion === undefined ||
    suggestion === '' ||
    change?.startLine !== observation.startLine
  ) {
    return [];
  }
  const normalize = (text: string) => text.replace(/\r\n/g, '\n');
  const replacement = normalize(suggestion);
  const original = normalize(observation.original);
  if (
    original === replacement ||
    normalize(change.removed) !== original ||
    normalize(change.added) !== replacement
  ) {
    return [];
  }
  const expected = replacement.split('\n');
  const lines = observation.fileAtCommit.split(/\r?\n/);
  const start = observation.startLine - 1;
  const actual = lines.slice(start, start + expected.length);
  if (actual.length !== expected.length || actual.some((line, i) => line !== expected[i])) {
    return [];
  }
  return [
    signal(
      ref,
      'suggestion_applied',
      'github_suggestion',
      {
        id: githubId(observation.commit.authorId, 'commit_author'),
        bot: false,
        unattributed: false,
      },
      observation.commit.committedAt,
      `github:suggestion:${observation.commentId}:${observation.commit.sha}:${ref.findingId}`,
    ),
  ];
}
