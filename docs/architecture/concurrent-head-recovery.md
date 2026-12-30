# Concurrent open pull request head recovery

`recoverOpenPullRequestHead` captures tenant, installation, pull request and head
fields before it calls the asynchronous snapshot resolver. It validates the returned
snapshot against those captured fields, then copies and freezes the resolved identity
before computing the shared `reviewRunProcessingKey` and calling atomic admission.
This keeps a mutable inventory candidate or resolver result from changing the identity
between validation, key calculation and admission.

`packages/db/test/open-pr-head-concurrency.test.ts` exercises two recoveries and a
webhook admission against one shared in-memory atomic admission fake. A barrier holds
both snapshot resolutions while caller-owned candidate objects are mutated, then holds
all three admissions while resolver-owned snapshot objects are mutated. The test checks
one run and one enqueue for their shared identity, and an independent run for a
separate head. Existing recovery tests continue to cover unresolved snapshots and
mismatches for tenant, installation, pull request and head.

This is offline concurrency coverage of the helper's identity contract. The fake does
not prove database transaction behavior, durable uniqueness across processes, workflow
enqueue atomicity, or integration with a live webhook queue. No schema or queue
integration changes are part of this coverage.
