# Arbitration receipt readback

`evaluateAndReadBackArbitration` wraps the existing arbitration recorder. A newly
recorded batch returns the independently evaluated records directly. When the
recorder reports a replay, throws, or returns an unknown response, the helper
reads retained records for the input tenant, run and head, then recomputes the
expected batch through `evaluateAndRecordArbitration` and compares the complete
records with the offline batch replay comparator.

The comparison requires exact finding coverage and checks each complete record,
including evidence references, normalized assessment and verifier details,
consensus and any resulting arbitration decision. Row order is immaterial.
Missing, duplicate, foreign, extra, changed or invalid rows produce a bounded
conflict response. A failed read returns unavailable. Neither result changes
retained history. Diagnostics contain only finding IDs from the expected batch
and fixed discrepancy kinds.

The read callback receives the tenant, run and head scope so the caller can
perform an authorized scoped read. This helper does not authenticate that
callback, choose veto thresholds, change human-signoff policy, modify durable
schemas, or publish arbitration results. Its in-memory recording-store tests
cover accepted writes with lost acknowledgements, replayed reordered rows,
changed verifier evidence, alternate heads, and human-review and veto outcomes.
