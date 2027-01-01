# Aggregate check annotation restart boundaries

`packages/review/test/check-annotation-restart-boundaries.test.ts` exercises
`createAggregateCheckLifecycle` across a simulated process restart at 50-item
annotation batch boundaries. All calls stay local in memory with a recording
`CheckRunWriter` that models per-batch acknowledgements and readback snapshots.

## Replay inputs

- **Check run binding**:
  - Stable name: `CompleteTech Review` (`AGGREGATE_CHECK_NAME`).
  - Run ID: `0123456789abcdef0123456789abcdef`, external ID: `run:<runId>`.
  - Head SHA: 40-character lowercase hex (`a` repeated 40 times).
  - Dashboard URL: `https://app.example.test/dashboard/runs/<runId>` built with `dashboardRunUrl`.
  - Conclusion: `failure` under a deterministic clock.
- **Annotations**: 101 distinct `CheckRunAnnotation` entries (`src/file-0.ts` through
  `src/file-100.ts`, distinct line numbers and messages, rotating `failure`, `warning`,
  and `notice` levels). Partitioned with `batchCheckAnnotations` at the 50-item batch
  size (`CHECK_ANNOTATION_BATCH_SIZE`), this produces three simulated batches: `[50, 50, 1]`.
- **Oversized Unicode output**: `summary` (`Summary: ` + 65,535 `🌱` code points) and
  `text` (`Details: ` + 65,535 `🧪` code points). Both exceed `CHECK_OUTPUT_TEXT_LIMIT`
  (65,535 Unicode code points) using astral-plane characters so `createAggregateCheckLifecycle`
  must truncate through `boundCheckOutputText` without splitting UTF-16 surrogate pairs.
- **Injected batch-boundary faults**:
  - Uncertain middle update (batch 2 of `[50, 50, 1]`): accepted remotely with lost
    acknowledgement versus timed out before remote acceptance.
  - First batch boundary (batch 1 of `[50, 50, 1]`): accepted remotely with lost
    acknowledgement (50 confirmed, 51 pending).
  - Final annotation batch boundary (batch 3 of `[50, 50, 1]`): accepted remotely with
    lost acknowledgement (101 confirmed, 0 pending).
  - Terminal update boundary: `completed` update accepted remotely with lost
    acknowledgement.
  - Inconclusive readbacks: incomplete pagination, count/item length mismatch,
    reordered or duplicated annotations, extra unexpected annotations, head/run/URL/name
    drift, unexpected `queued` status, and mismatched terminal conclusions.
  - Post-reconciliation guards: mismatched `runId` or `head_sha` on the completion
    payload, preflight `get` drift, pre-append cancellation via `AbortSignal`, and
    `expectedCheck` continuity drift between `get` and `appendAnnotations`.

## Expected observations

- **Uncertain state halts the original instance**: any error during `appendAnnotations`
  or `update` moves the active lifecycle to `update_uncertain` without calling the
  terminal `update`. Retrying the original instance throws `CheckRunLifecycleError`
  (`reason: 'transition'`) with zero additional writer calls.
- **Confirmed middle-batch recovery**:
  - Attempt 1 sends simulated batches `[50, 50]` (batch 1 acknowledged, batch 2 applied
    remotely with lost acknowledgement).
  - Complete readback verifies check identity (`id`, `name`, `headSha`, `externalId`,
    `detailsUrl`, `status: 'in_progress'`, `conclusion: null`) and exact prefix match of
    the first 100 annotations in order.
  - A fresh `createAggregateCheckLifecycle` reconstructed from `existing: { id, status: 'in_progress' }`
    receives only the 1 pending annotation (`annotations[100]`), sends one simulated batch
    of `[1]`, and sends **exactly one** terminal `completed` update with `conclusion: 'failure'`.
  - Cumulative remote annotations equal all 101 distinct items in exact original order
    with zero duplicates or omissions.
- **Other batch boundaries**:
  - Confirmed batch 1 (50 items) leaves a 51-item remainder delivered across simulated
    batches `[50, 1]` plus one terminal update.
  - Confirmed batch 3 (101 items) leaves an empty remainder (`[]`); the reconstructed
    lifecycle skips `appendAnnotations` and sends only the terminal `completed` update.
  - Confirmed terminal completion (`status: 'completed'`, matching conclusion and all 101
    annotations) reconstructs a terminal lifecycle that refuses `queue`, `start`, and
    `complete` with zero further writes.
- **Inconclusive readback halts further writes until resolved**:
  - When batch 2 timed out and readback observes only 50 annotations (or readback is
    incomplete, count-mismatched, reordered, duplicated, or identity-drifted), caller
    reconciliation returns `inconclusive` and sends zero additional `get`,
    `appendAnnotations`, or `update` calls.
  - Once the uncertain batch lands and a complete, verified readback confirms all 100
    annotations, recovery proceeds with only the 1 pending annotation and completes once.
- **Bounded Unicode payload and binding consistency**:
  - Every simulated annotation batch across both processes and the single terminal
    `completed` update carry the identical bounded `output`: 65,535 Unicode code points
    each for `summary` and `text`, ending in `\n… [truncated]` with no unpaired UTF-16
    surrogates.
  - `create`, `in_progress`, every `appendAnnotations` `expectedCheck`, and the terminal
    `completed` update preserve `headSha`, `externalId`, `AGGREGATE_CHECK_NAME`, and
    `detailsUrl`.

## Limits of this offline proof

- **Caller-owned reconciliation is modeled in the test**: `createAggregateCheckLifecycle`
  itself does not read back annotations, persist batch watermarks, or compute remainders.
  Durable send intent, batch-level watermarks, cross-process leases, and worker restart
  wiring remain outside `@ctr/review`.
- **Simulated batching and transport**: the recording writer partitions annotations in
  memory with `batchCheckAnnotations` rather than speaking HTTP or invoking
  `@ctr/github-app`'s `createCheckRunClient` over loopback or live GitHub.
- **No live GitHub or authorization proof**: this suite does not verify live GitHub
  Check Runs API behavior, real installation permissions, secondary rate limits,
  retry-after pacing, or dashboard page rendering behind authentication.
- **Unresolved product naming decision**: the test uses `CompleteTech Review`
  (`AGGREGATE_CHECK_NAME`). Confirming `CompleteTech Review` versus `Multi-Agent Code
Review` as the public check name (issue #392) remains an owner decision.
