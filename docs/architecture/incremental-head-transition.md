# Incremental head transition

[incremental-head-transition.test.ts](../../packages/review/test/incremental-head-transition.test.ts)
exercises the pinned [workflow-incremental-v1.json](../examples/workflow-incremental-v1.json)
smoke runner across overlapping synthetic head transitions alongside
`projectResultHistory`. It builds directly on the existing
[incremental workflow smoke](incremental-workflow-smoke.md),
[incremental history replay](incremental-history-replay.md), and
[incremental review planning](incremental-review.md) helpers.

## Scenarios covered

- **Overlapping heads with a late stale result.** A deferred promise holds the
  first head's verifier pending while a second run at a newer head completes
  with an open finding. Releasing the earlier successful response afterward
  lets the first smoke run finish on its own head, while `projectResultHistory`
  marks the late result `stale: true`, leaves the newer projection immutable,
  and keeps the newer head's conclusion `incomplete` while required work is
  missing.
- **Exact verification requests for unchanged paths.** Open findings remain in
  the verifier request list at the newer head in sorted order even when their
  paths are unchanged; closed findings are omitted and unaffected specialists
  are not dispatched.
- **Malformed comparison rejection.** Identical base and head SHAs or invalid
  traversal paths fail in `previous-findings`, prevent `changed-code-verifier`
  and `finish`, and never invoke specialist or verifier handlers.
- **No partial verification list on failure.** When the first verification
  succeeds and the second either throws or returns a stale head, the smoke run
  fails, prevents `finish`, and returns an empty verification list rather than
  exposing partial results.

## Scope and open decisions

This test uses synthetic snapshots and deferred promises offline. It does not
select a production fallback policy, persist result history, register the
Incremental preset, or run against the real corpus or live providers. Owner
decisions about reusable prior findings/context and full-review fallback remain
open under #452.
