# Stale review selection

The offline `planStaleReviewDismissals` function selects recorded review IDs whose
observed author is the review app's bot, whose commit differs from the supplied
current head, and whose state is APPROVED or CHANGES_REQUESTED. Both the publication
receipt and bot identity must match. Current-head reviews, unrecorded reviews,
other authors, comments and already dismissed reviews are excluded. Invalid or
duplicate observations fail the whole plan. The dry-run composer already defaults
to COMMENT, and the mock publisher upserts retries for one run key; neither handles
stale reviews on GitHub.

This is selection only, not an authorization boundary or an active publisher. The
caller must obtain trusted, complete, PR-scoped publication receipts and GitHub
observations, verify the app identity and current head, and serialize/reconcile
publication and dismissal under concurrent pushes and ambiguous API failures.
A returned ID is not authorization to dismiss it later without revalidation. A
newest review may not yet exist on a new push, and multiple reviews can exist on
one head; this plan does not establish their ordering or make one authoritative.
COMMENT reviews cannot be dismissed using the verdict dismissal operation; visible
supersession for them remains publisher work. Live reviewKey upsert, event wiring,
GitHub permission and API verification remain blocked on the live publisher. No
APPROVE capability is enabled by this work; ADR 0003 governs that decision.

## Opt-in and dismissal readiness

The organization opt-in and path allowlist requested by #784 are not implemented.
ADR 0003 prohibits enabling APPROVE in v1 and requires a new ADR and security
review before a later capability. The local publication boundary accepts only
COMMENT under the comment-only policy; state-driven verdicts are in-memory
previews, not permission to publish either APPROVE or REQUEST_CHANGES.

Automatic dismissal on push and its full audit trail are also not implemented.
The selector above is only an offline plan, and a dismissal feedback signal is
not a record of the decision, attempted write, outcome and reconciliation. The
publisher owners must implement and verify the trusted event, receipt, identity,
current-head and concurrency boundaries described above, including durable audit
and recovery of ambiguous outcomes. Live GitHub permissions, dismissal behavior
and audit evidence require verification in an authorized sandbox. The owner must
decide any change to the accepted approval policy; this document does not make it.

The CI unit test `packages/review/test/stale-review-plan.test.ts` exercises a
change of supplied head, exclusion of another author's review and a comment,
and an already dismissed verdict. It demonstrates selection, not a push event
or a GitHub dismissal. The publisher team must implement and test those paths,
including visible COMMENT supersession and concurrent or failed writes, before
the new-push acceptance criterion can be established end to end.
