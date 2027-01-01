# Dry publisher checkpoint replay

This note documents the offline recovery test in
[dry-publisher-checkpoint-replay.test.ts](../../apps/worker/test/dry-publisher-checkpoint-replay.test.ts).
It exercises `createWorkflowDryPublisherHandler`, `MockReviewPublisher` in a
temporary directory, `dispatchWorkflowNode`, and `commitWorkflowNodeCompletion`
against a single-writer in-memory compare-and-commit port.

## Scenario

A pinned workflow runs `start` -> `review-output` -> `publish` (`channel:
'github'`, `mode: 'dry_run'`) -> `finish`. The dry publisher writes its local
review record, then the checkpoint port throws to simulate a lost response.
`commitWorkflowNodeCompletion` returns `{ kind: 'acknowledgement_unknown' }`
without retrying. Recovery reconstructs the next dispatch from the retained
serialized checkpoint snapshot.

| Case               | Retained checkpoint                 | Expected result                                                                                                                                                                                                                           |
| ------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Committed response | Includes `publish` terminal record  | Replay reports `finish` ready. Dispatching `publish` returns `already_completed` without calling `MockReviewPublisher.publish` or `copyOutput`. Committing `already_completed` returns `not_committed` with no storage writes.            |
| Uncommitted retry  | Stops at `review-output`            | Replay reports `publish` ready. Re-dispatching runs the dry publisher with the same `reviewKey` and payload content, leaves one local JSON record with identical bytes, and commits cleanly against the retained ledger.                  |
| Mismatched pins    | Unchanged (`start`/`review-output`) | Mismatched digest rejects dispatch before copying or calling the publisher. Mismatched `reviewedSha` fails the handler with no local write. Mismatched tenant, version, run, template, or digest pins reject commit before any port call. |

In both recovery paths, `finish` receives only the direct `publish` dependency,
whose value is the bounded `WorkflowDryPublisherReceipt` containing the original
`runId`, `reviewedSha`, `reviewKey`, `repository`, `pullRequestNumber`,
`reviewEvent: 'COMMENT'`, `reviewEventPolicy: 'comment_only'`, and `dryRun: true`
without review bodies, inline comments, or check output text.

## Limits

- **Single-writer local fixture:** `MockReviewPublisher` writes JSON files to a
  local temporary directory and the owned compare-and-commit port lives in
  memory. Neither coordinates concurrent writers or provides durable Postgres
  storage.
- **No remote publication:** The workflow node is locked to `dry_run`. No GitHub
  API call, live mode handler, or remote retry runs.
- **No Temporal orchestration:** This test does not register a Temporal activity,
  run a Temporal worker, or verify Temporal event-history replay. Durable
  storage adapters and live execution foundations remain open with workflow
  maintainers.

Run from the repository root with one test worker:

```sh
pnpm --filter @ctr/worker test --maxWorkers=1 test/dry-publisher-checkpoint-replay.test.ts
```
