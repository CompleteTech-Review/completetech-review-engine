# Aggregate completion readback

The annotation client roundtrip covers an ambiguous completion response across a
publisher restart. It sends all annotation batches, accepts the completed update in
the controlled transport, then drops that response. The original lifecycle becomes
`update_uncertain` and refuses another write. A fresh client reads the stored check
and confirms its ID, stable name, head SHA, `run:<runId>` external ID, dashboard URL,
completed status and conclusion. A lifecycle restored with that terminal status
refuses another completion without creating a check, appending annotations or
sending another completion.

The test also starts a stale lifecycle from `in_progress` while the stored check is
already completed. Its preflight read detects the status mismatch and blocks the
write before another annotation append or completion request.

This is local synthetic transport coverage for the existing client and lifecycle.
It does not add production reconciliation or retry policy, and it does not establish
behavior against live GitHub.
