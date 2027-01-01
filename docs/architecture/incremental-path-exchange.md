# Incremental review across explicit path exchanges

[incremental-path-exchange.test.ts](../../packages/review/test/incremental-path-exchange.test.ts)
combines `planIncrementalReview`, the incremental workflow smoke runner, and
`runMockReviewWithReconciliation` for synthetic path changes. It covers two
files exchanging paths in one comparison and a separate move into a vacated
path. Agent scopes mention old and new names independently, and the explicit
finding identity maps each prior snippet to its asserted destination. The test
also reverses input order and includes a closed finding control.

The planner selects each overlapping agent once, including an agent scoped to
both exchanged names. Every open finding is sent for verification at the new
head. Reconciliation matches the supplied snippet identity at its destination
even when that path is still present in the comparison. Repeating the snippet
makes the observer reject the ambiguous candidate set with `UNANCHORABLE`, so
the test retains uncertainty instead of selecting a repeated occurrence.

## Evidence limits

Rename identity is explicit test input. The reconciliation API observes bytes
at the path supplied in the prior record; it does not infer a rename, inspect
Git, authenticate snapshots or history, or establish durable cross-run finding
identity. The test constructs the prior record using the asserted destination
and prior source snippet so the existing observer can compare those bytes.
Production callers still need a trusted source for old-to-new identity and
history. These annotations do not change finding lifecycle or publication
decisions.
