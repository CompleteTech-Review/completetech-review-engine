# Incremental anchor replay

`incremental-anchor-replay.test.ts` exercises the pinned incremental workflow
fixture with the real `runMockReviewWithReconciliation` entrypoint. It verifies a
moved finding and an unchanged finding, observes scoped absence without changing
workflow status, and prevents graph finish when the mock review rejects duplicate
anchors.

`incremental-closure-replay.test.ts` carries an explicit caller-owned inventory
through three heads. At the first head, the `security` specialist runs and both
open finding IDs are checked: one anchor moved and remains open, while the other
is absent in its observed path. A synthetic caller policy explicitly marks that
second verification closed. Only after the complete verifier batch succeeds does
the test replace the inventory with the returned statuses. At the next head, a
documentation-only edit runs only `docs` and rechecks only the still-open moved
finding. At the third head, reintroduced code runs `security`; only the open
finding is an incremental verification request. Separately, reconciliation of
the closed finding against caller-asserted resolved history classifies its
reintroduced anchor as `regressed`, while the open finding is an ordinary
`unchanged` recheck. The test also supplies a prior snapshot with duplicate
anchors and a valid current snapshot. The observer returns `unknown`, the verifier fails after an
earlier finding was checked, and the prior inventory remains intact.

The workflow inventory and reconciliation history are caller-managed test data.
`resolved_in_observed_scope` means only that the target was absent from the
supplied path snapshot; only the synthetic verifier's explicit `closed` response
changes the next inventory. These examples use mock snapshots and caller-asserted
history. They do not authenticate Git snapshots or ancestry, choose a durable
history source, infer lifecycle in production, approve a review, publish results,
or extend reconciliation beyond the supported rule and observed scope. The
bounded observer and production integration responsibilities remain as described
in [`finding-reconciliation.md`](finding-reconciliation.md).
