# Aggregate dashboard link continuity

`packages/evaluation/test/aggregate-dashboard-continuity.test.ts` runs
`createAggregateCheckLifecycle` through the real `@ctr/github-app` check client
with a local recording `fetch` transport. The transport uses a synthetic App
binding and retains only request methods, routes and JSON bodies. It does not
retain authorization headers or contact GitHub.

The lifecycle creates the stable `CompleteTech Review` check with the run's
dashboard URL, starts it, reads its in-progress record back, restores a lifecycle
from that record, appends 57 Unicode annotations in batches of 50 and 7, then
completes with a `failure` conclusion. Assertions cover the run URL on creation,
start and completion; the annotation PATCHes omit `details_url` and the modeled
check retains the same URL across both writes. The test also bounds the Unicode
summary to 65,535 code points and reads back the terminal conclusion and URL.

Observed requests in the successful case are one installation token POST, one
check-run create POST, a GET before start, a start PATCH, a GET to restore the
stored in-progress check, a preflight GET before completion, an annotation
preflight GET, two annotation PATCHes, a completion PATCH and a terminal
readback GET. All check-run requests use
`/repos/owner/repo/check-runs/5101`. The replay case changes the persisted
`details_url` to another dashboard run while retaining the check ID, name, head
and in-progress status. Preflight issues one GET, rejects the mismatch, and
sends no further PATCH or annotation writes.

This verifies client and lifecycle behavior against the controlled transport.
Live GitHub acceptance and dashboard serving are not exercised.
