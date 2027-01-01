# Remediation history prefix validation

Before `executeRemediationCycles` honors a stored terminal resolution, it
validates every row in the stored prefix against the pinned run and node. The
prefix must have contiguous cycle identities, the same dependency order,
timeout, cost and scope, valid outcomes and dense nonblank evidence references.
A resolved outcome is valid only in the final row. A malformed prefix is
rejected before verification or append, so it cannot produce a resolved replay.

`apps/worker/test/remediation-history-prefix-validation.test.ts` generates
bounded resolved histories and corrupts each earlier row independently across
those bindings and evidence density. It checks that rejection leaves records
untouched, then restores clean history and replays it to demonstrate lock
release. A valid unresolved prefix case confirms that execution performs one
new verification and appends the next cycle.

This is an offline contract test using an in-memory store and synthetic
verification. It does not establish cross-process locking or durable store
behavior.
