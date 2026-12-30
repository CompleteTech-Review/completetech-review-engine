# Offline workflow dry-run publisher

`createWorkflowDryPublisherHandler` implements the `dry_run` branch of the
`publisher` node through the existing `WorkflowNodeHandlers` interface. It
performs no GitHub writes, no live retries, and does not change ADR 0003
(`COMMENT` reviews under `comment_only` policy plus the aggregate check).

## Exercising the handler

Pass the handler to `dispatchWorkflowNode` under `handlers.publisher` with:

- `sourceNodeId`: the exact direct predecessor node ID whose output holds the
  dry-run publication payload (must appear in `node.dependsOn`).
- `repository`: independently supplied expected `owner/repo` name (matched
  case-insensitively to align with `buildRunId` and `MockReviewPublisher`).
- `pullRequestNumber`: independently supplied expected positive safe integer PR
  number.
- `reviewedSha`: independently supplied expected 40-character lowercase hex
  commit SHA.
- `publisher`: a `MockReviewPublisher` pointing at a temporary directory or an
  injected equivalent implementing `publish(payload: DryRunPayload): MockPublishedReview`.

Before calling `publisher.publish`, the handler rejects:

- `live` mode or non-`github` channels,
- invalid handler options,
- `sourceNodeId` values that are not direct predecessors or are missing from
  `dependencies`,
- malformed payloads rejected by `@ctr/review`'s `parsePublicationOutputs`,
- non-`COMMENT` review events or non-`comment_only` policies,
- mismatched `repository`, `pullRequestNumber`, or commit SHA across `headSha`,
  `summary.headSha`, `review.commit_id`, and `check.head_sha`.

Only the validated publication fields (round-tripped through JSON) are passed to
`publisher.publish`. On success, the handler verifies the returned mock receipt
identity and returns bounded metadata (`kind`, `channel`, `mode`, `runId`,
`reviewKey`, `repository`, `pullRequestNumber`, `reviewedSha`, `reviewEvent`,
`reviewEventPolicy`, `checkName`, `checkConclusion`, `commentCount`, `dryRun`)
without copying review bodies, inline comments, or check output text into the
workflow ledger.

Failures inside the handler or local publisher are caught by
`dispatchWorkflowNode` and recorded as `{ status: 'failed' }` with
`outcome: 'handler_failed'` without leaking error details.

## Limits of local replay

- **Single-writer local adapter:** `MockReviewPublisher` writes JSON files to a
  local directory for offline testing. It is not a GitHub transport, does not
  coordinate concurrent writers, and is not a production receipt store.
- **Ledger snapshot dependency:** `dispatchWorkflowNode` returns
  `already_completed` without invoking the publisher only when the supplied
  ledger snapshot already contains the terminal record for the publisher node.
  Callers must serialize dispatch and persist completion records and outputs
  atomically; a stale ledger snapshot can still cause repeated local writes.
- **No live orchestration or retries:** This handler does not register a
  Temporal activity, enforce timeouts, perform GitHub retries, or handle `live`
  mode publication.
