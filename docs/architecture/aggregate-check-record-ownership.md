# Aggregate check record ownership

The aggregate check lifecycle retains owned plain snapshots of verified records and
configuration values instead of re-reading writer-supplied objects or option getters.

During construction, `createAggregateCheckLifecycle` captures `options.headSha` once
before validating and storing it, and captures `options.existing`, `existing.id` and
`existing.status` once each before validating the resumed check identity and status.
`options.queuedEstimate` is also read once.

In `verify()`, each response field (`id`, `name`, `headSha`, `externalId`, `status`,
`conclusion` and `detailsUrl`) is copied once into a plain `CheckRunRecord` after
checking that the response is a non-null object. All validation checks run against that
captured record, and `verify()` returns the frozen snapshot. `step()` commits
`checkRunId` from the frozen record and returns it, so subsequent preflight reads and
updates always target the first validated ID and earlier receipts remain stable even
when a writer recycles its response object or exposes changing getters.

Malformed preflight reads fail with `CheckRunLifecycleError('response', ...)` before
any write and leave the lifecycle status unchanged so the caller may retry. Invalid
write confirmations fail with `CheckRunLifecycleError('response', ...)` and transition
to `create_uncertain` or `update_uncertain`, requiring reconciliation before retry.

Dashboard URLs, the public aggregate check name and all network boundaries are
unchanged. Offline Vitest tests in
`packages/review/test/aggregate-check-record-ownership.test.ts` exercise the local
writer seam only and do not verify live GitHub API behavior or external
reconciliation.
