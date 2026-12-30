# Aggregate annotation delivery

`createAggregateCheckLifecycle` in `@ctr/review` accepts an optional `annotations` list at completion and delivers it through `CheckRunWriter.appendAnnotations`, which matches `@ctr/github-app`'s `CheckRunClient.appendAnnotations` signature. This covers the offline lifecycle integration for issue #401 while keeping the check name (`CompleteTech Review`), conclusions and GitHub client unchanged.

## Contract

- Callers without `annotations` (or with an empty array `[]`) skip `appendAnnotations` and proceed directly to the terminal `completed` update. Writers without `appendAnnotations` remain compatible for those calls.
- Callers with non-empty `annotations` pass already validated and authorized annotation entries. The lifecycle snapshots the array before async work so caller mutations during preflight reads cannot alter delivery.
- When `annotations` is non-empty, `writer.appendAnnotations` must be present; otherwise completion rejects with a `configuration` error before any read or write, leaving the lifecycle `in_progress`. Transition guards (such as `completed`, `busy` or uncertain states) still take precedence.
- Before appending, the lifecycle reads the check run (`get`) and verifies its `id`, `name`, `headSha`, `externalId`, `detailsUrl`, `status === 'in_progress'` and `conclusion === null`. Identity drift or an unexpected state rejects with a `response` error before appending or updating.
- The lifecycle reuses the exact bounded completion `output` (summary and text bounded to 65,535 Unicode code points with a truncation notice) and passes the full snapshotted annotation list to `writer.appendAnnotations` once before the terminal `update`, delegating 50-item batching, per-batch count checks and client validation to the client.

## Concurrency, cancellation and recovery limits

- The in-flight `busy` guard spans `get`, `appendAnnotations` and the terminal `update`. A concurrent `complete()` call rejects with a `transition` error without repeating appends or updates.
- If `signal` is aborted before `appendAnnotations` begins (during or immediately after the preflight read), no append or update is sent and the lifecycle remains `in_progress`.
- If `appendAnnotations` throws (including a transport error, cancellation mid-append, or a partial failure after an earlier batch was accepted), the lifecycle moves to `update_uncertain`, does not call `update`, and refuses further steps. It never replays the entire annotation list or reports a successful completion.
- If `signal` is aborted after `appendAnnotations` resolves and before `update` is sent, or if `update` fails or returns a mismatched response after annotations were appended, the lifecycle moves to `update_uncertain` and refuses further steps so annotations are not appended again.
- Recovery across an uncertain append or completion requires external reconciliation (reading the check run and its accepted annotations outside the lifecycle, persisting durable send intent, and deciding whether and how to finish). The lifecycle itself provides no automatic replay, deduplication of partially accepted batches, or cross-process locking.
- Offline recording-writer tests do not demonstrate live GitHub acceptance, rate-limit behavior, or dashboard rendering. Durable send intent, worker wiring and live installation verification remain open.
