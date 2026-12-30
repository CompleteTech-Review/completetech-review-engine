# Incremental anchor replay

`incremental-anchor-replay.test.ts` exercises the pinned incremental workflow
fixture with the real `runMockReviewWithReconciliation` entrypoint. Its synthetic
plan has one specialist scoped to the changed path and one unrelated specialist;
the smoke runner invokes only the overlapping specialist. It rechecks two
previously open findings at the planned head, including one on an unchanged path.
The reconciliation inputs are supplied same-path snapshots, and prior finding
fingerprints are produced by the mock review fixture.

The supported `security/no-eval` observation covers a moved line, a complete
absence in the supplied current path, and an ambiguous current match. A moved
match retains its finding identity and reports its new line. Absence is reported
as `resolved_in_observed_scope`; it does not change the workflow finding status
or establish semantic resolution. An unknown observation makes the injected
verifier fail, and graph replay prevents finish. Assertions pin specialist and
verification invocation counts, finding IDs and the new head.

This is offline test coverage for supplied bytes and heads. It does not
authenticate Git snapshots or ancestry, provide durable history, infer finding
lifecycle, approve a review, publish results, or extend reconciliation beyond
the supported rule and observed scope. The bounded observer and production
integration responsibilities remain as described in
[`finding-reconciliation.md`](finding-reconciliation.md).
