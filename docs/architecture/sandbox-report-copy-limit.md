# Sandbox report copy limit

`createOfflineToolPackExecutor` checks each succeeded report view's intrinsic
`byteLength` against the captured frozen `request.maxReportBytes` limit before
allocating a copy. The check stays inside a package-private helper in
`sandbox-pack-executor.ts`.

When the report view is empty or exceeds `request.maxReportBytes` (or the limit
is not a positive safe integer), the helper returns a fresh empty `Uint8Array`
without calling `slice()` on the backing buffer. The session is still disposed
once in `finally`, cleanup errors still propagate as `execution_failed` without
ingestion, and the runner rejects the empty output with `invalid_report`.

Valid views—including small subarrays backed by large buffers and reports at the
exact byte limit—are still copied before disposal so cleanup mutation cannot
alter the bytes passed to the runner and ingestion. Existing byte limits,
sandbox request fields, and policy rules are unchanged.

Tests use an injected offline backend only; production sandbox enforcement of
report generation bounds remains open under the sandbox-host work.
