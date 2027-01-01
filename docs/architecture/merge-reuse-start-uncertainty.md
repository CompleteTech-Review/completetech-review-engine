# Merge reuse start uncertainty

`apps/worker/test/merge-reuse-start-uncertainty.test.ts` drives
`createMergeGroupCheckReporter` through the check client with an injected in-memory
transport and synthetic App installation. It covers three failures before
completion: a queued create applied remotely before its response was lost, an
`in_progress` update applied before its response was lost, and a readback whose
check belongs to a different head. The fixture records requests and retains remote
check state so the test can verify that each uncertain attempt sends no later
transition and that calling the same reporter again sends no request.

Each case then reports a distinct group head using the same reporter and confirms
that it can complete. Successful writes are checked against the group head SHA and
the associated dashboard run URL and external run identity. The check name and model
invocation are outside this coverage.

The deduplication set belongs to one reporter instance, is process local and is
bounded to 10,000 attempts. It prevents a repeated call within that instance from
replaying a potentially accepted write. It does not survive a process restart or
reporter replacement, and it does not coordinate separate processes. Durable
publication intent, an exclusive lease and reconciliation of uncertain remote state
remain necessary before retrying across those boundaries. This synthetic test does
not establish live GitHub behavior, durable recovery or end-to-end worker dispatch.
