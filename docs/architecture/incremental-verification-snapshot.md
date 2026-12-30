# Incremental verification snapshot

The pinned incremental workflow smoke runner captures each verifier response's
finding ID, head SHA and status once, before validating it. Validation and the
returned verification record use that same observation, so a changing response
cannot pass with one status and later be recorded with another. Records remain
private until every requested open finding has passed validation; a mismatch or
stale head fails the verifier stage, prevents finish and returns no partial
verification list.

The synthetic regression exercises a rename with specialists scoped to both the
old and new paths, ignores an unrelated specialist, and verifies open findings
including one outside the changed files. It also checks a status getter that
changes on subsequent reads, plus later mismatched finding and stale-head
responses.

This remains offline smoke coverage over caller-supplied inputs and injected
callbacks. It does not authenticate repository snapshots, establish ancestry,
persist verification history, enforce production lifecycle policy, publish
results or establish that a finding is semantically resolved. Production
integration still owns trusted input acquisition, durable execution and
publication-time revalidation, as described in
[`incremental-workflow-smoke.md`](incremental-workflow-smoke.md).
