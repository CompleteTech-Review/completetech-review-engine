# Reaction feedback batch mapping

`packages/github-app/src/reaction-feedback-batch.ts` composes `mapCommentReactions` from
`packages/github-app/src/feedback-signals.ts` over a bounded sequence of already-fetched
GitHub reaction pages for a single published pull request review comment.

This module is an offline composition helper for issue #782 (`CTR-E09-F07-T01`). It does
not poll GitHub, derive actor eligibility, emit withdrawals for removed reactions, or
write to the database.

## Supplying observations

Call `mapCommentReactionPages(binding, pages, limits?)` with:

- **`binding`** (`CommentReactionBinding`):
  - `commentId`: positive safe integer identifying the single published inline comment.
  - `finding`: `{ findingId, reviewRunId }` verified by the caller from its published-finding
    mapping (both non-empty strings up to 200 characters, matching `CapturedFeedbackSignalSchema`).
  - `eligibleReactorIds`: `ReadonlySet<number>` of positive safe GitHub user ids whose
    reactions may score.
- **`pages`** (`Iterable<CommentReactionPage>`): already-fetched pages in read order, where
  each page contains:
  - `commentId`: must match `binding.commentId`.
  - `reactions`: raw REST reaction array passed directly to `mapCommentReactions`.
  - `nextCursor`: unique non-empty trimmed continuation string when another page follows, or
    `null` on the explicit final page.
- **`limits`** (optional `ReactionBatchLimits`):
  - `maxPages` (default `100`): upper bound on pages accepted in one read.
  - `maxReactions` (default `10_000`): upper bound on raw reaction entries counted across all
    pages before overlap collapse.

## Guarantees

1. **Upfront capture**: `binding.commentId`, `binding.finding`, and `binding.eligibleReactorIds`
   are validated and copied before the page iterator is entered. Mutating caller-owned objects
   mid-iteration does not affect the mapping.
2. **Single-comment scope**: an internal single-entry `PublishedFindingIndex` is built from the
   captured binding. Any page with a different `commentId` throws
   `ReactionBatchError('scope_mismatch')`.
3. **Explicit completion and loop rejection**: zero pages or a final page with a non-null
   `nextCursor` throws `ReactionBatchError('incomplete')`. Pages after `nextCursor: null` throw
   `ReactionBatchError('after_completion')`. Repeated cursors throw
   `ReactionBatchError('repeated_continuation')`. Empty, whitespace-padded, or non-string
   non-null cursors throw `ReactionBatchError('continuation')`.
4. **Overlap collapse and conflict rejection**: mapped signals are keyed by
   `signal.idempotencyKey` (`github:reaction:<id>:<findingId>`). Identical overlapping entries
   collapse to one signal. Entries sharing an `idempotencyKey` with any differing field
   (verdict, actor, timestamp string, or finding scope) throw
   `ReactionBatchError('conflicting_duplicate')`.
5. **All-or-nothing return**: `ReactionFeedbackBatchResult` (`{ commentId, finding, pageCount, complete: true, signals }`) is returned only after the full sequence validates. Any
   `ReactionBatchError`, `FeedbackPayloadError`, or iterator error aborts without returning
   partial signals.

## Out of scope

- Live GitHub polling and pagination transport.
- Deriving `eligibleReactorIds` (PR author plus permission-checked collaborators).
- Withdrawal semantics for reactions removed between polls.
- Append-only database persistence and evaluation-gate wiring.
