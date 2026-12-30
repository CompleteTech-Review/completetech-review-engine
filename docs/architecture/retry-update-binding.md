# Review retry update binding

The pure review retry planner treats an omitted `update` field as an ordinary
review retry. Any supplied value must be a valid deliberate update containing a
positive existing review ID and a persisted write key distinct from the current
write key. Malformed supplied values fail before observation handling, including
when reconciliation reports confirmed absence; they cannot fall through into a
new-review retry.

For a valid update, pending state requests reconciliation and unknown state
defers. Confirmed absence waits until the supplied Retry-After deadline, then
dispatches an update using the recorded review key, the update's recorded write
key, and the existing review ID. A completed receipt or accepted observation
must bind to that same target ID. Acceptance returns a receipt and replay returns
that receipt without dispatch.

Review identifiers and receipt digests must contain a non-whitespace character.
Otherwise-valid opaque values are preserved verbatim; the planner does not trim
or normalize them. The planner remains a pure decision function: the caller
provides durable keys, reconciliation facts, time, head state and authorization.
It does not access GitHub, persist receipts, serialize concurrent attempts or
schedule retries. The tests use synthetic observations and establish planner
decisions only; integrated publisher behavior remains to be verified by its
caller and service-level tests.
