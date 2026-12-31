# Dry-run publisher content confirmation

`createWorkflowDryPublisherHandler` confirms that a successful local publisher
receipt preserves both identity and review content submitted in `dry_run` mode.

## What is verified

Before invoking `publisher.publish`, the handler captures an independent JSON
copy of the sanitized `review` (`event`, `commit_id`, `body`, and ordered
`comments`) and the expected receipt identity metadata.

After `publisher.publish` returns, the handler verifies:

- **Identity:** `reviewKey`, case-insensitive `repository`, and
  `pullRequestNumber` match the expected values.
- **Review envelope:** `review` is a plain object containing only `event`,
  `commit_id`, `body`, and `comments`, with matching `event`, `commit_id`, and
  `body`.
- **Ordered comments:** `comments` has the exact same length and each entry at
  its original index contains only the expected keys with matching values
  (`path`, `line`, `side`, `body`, and for multi-line comments `start_line` and
  `start_side`). Suggestion blocks inside comment bodies and ordinary reply
  text are compared verbatim.

Any missing, reordered, changed, or extra review or comment content throws an
error. `dispatchWorkflowNode` catches the failure and records a sanitized
`handler_failed` outcome with no successful receipt and no leaked review text.
If an adapter mutates the submitted payload argument in place and returns it,
the independent snapshot detects the mutation and rejects the receipt.

Live publisher mode remains disabled.

## Limits of local confirmation

- **Adapter return value only:** Content confirmation checks the receipt
  returned by `publisher.publish`. It does not independently re-read the local
  directory or verify external durability.
- **Not a GitHub confirmation:** `MockReviewPublisher` is a single-writer
  local test adapter. Remote GitHub publication, transport retries, and
  server-side confirmation are not exercised or proven here.
- **No check body confirmation:** `MockPublishedReview` records the review
  payload and identity, not the aggregate check output body.
