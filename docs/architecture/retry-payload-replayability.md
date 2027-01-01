# Retry payload replayability

`compareRetryPayloadReplayability` compares two caller-normalized snapshots
offline without sending requests or inspecting application payloads. Each
operation declares its `bodyMode` (`buffered`, `rebuild-callback`,
`single-use-stream`, or `none`), a complete finite error-code domain, and one
route per error code specifying whether it is `retry` or `terminal` together
with its normalized `failurePhase` (`before-body-consumption`,
`after-body-consumption`, or `unknown`).

For each operation and error code, the comparison classifies whether a retry
can replay the request body:

- Terminal routes are not retried and produce no diagnostic.
- Routes whose body mode is `buffered`, `rebuild-callback`, or `none` are
  treated as replayable.
- On a `single-use-stream`, failures with `before-body-consumption` are
  treated as replayable, failures with `after-body-consumption` are flagged as
  `non-replayable-retry-added` when newly introduced, and failures with
  `unknown` phase are flagged as `inconclusive` when newly introduced.

Unchanged non-replayable or inconclusive routes are not re-reported. Each
diagnostic includes the `operationId`, `errorCode`, declared `bodyMode`,
`failurePhase`, normalized `sources` (repository, revision, path, and line
only), and `evidenceLevel: 'static_tool'`.

Replayability is evaluated independently of idempotency and timeout judgments.
Extra fields such as idempotency flags, timeout settings, or source snippets
are ignored and never copied into diagnostics.

Both snapshots and every operation must be explicitly complete, share the same
repository with distinct revisions, use matching operation IDs and finite error
domains, and bind every route source to its snapshot's repository and revision.
Input and diagnostic counts are bounded by a limit of 1000 and output order is
deterministic.

## Unsupported cases

This `static_tool` comparison is limited to caller-normalized snapshots over
finite error-code domains. It does not:

- Send HTTP or RPC requests, execute retry code, or observe runtime streams.
- Inspect, buffer, hash, or classify application payloads.
- Infer body replayability from language-specific stream APIs, custom wrappers,
  or middleware ordering.
- Evaluate idempotency keys, side-effect safety, or timeout budgets.
- Resolve dynamic or partial consumption phases beyond the explicit
  `before-body-consumption`, `after-body-consumption`, and `unknown` values.

The caller remains responsible for verifying that normalized observations and
source coordinates are complete and bound to the reviewed revisions.
