# Paused workflow pin replay

The disposable PostgreSQL suite exercises a paused workflow using
`readPinnedWorkflow` and `replayWorkflowGraph`. It stores version 20 with an
`original-review` successor, reads that exact document, and records a partial
completion ledger for its successful trigger. After version 21 is inserted with
a different `later-audit` successor, the test opens a new tenant transaction and
reloads version 20. Replay marks only `original-review` ready; `finish` remains
waiting. Applying the version 20 ledger to version 21 rejects because the
document pin and ledger do not match.

The PostgreSQL fixture also attempts the original version identifiers under a
different tenant and expects the pinned read to reject. The fixture role remains
limited to `SELECT`, and the test remains behind `CTR_FIXTURE_TESTS=1`.

This verifies selection and graph classification across a pause in the fixture.
It does not persist a run start or completion ledger, authenticate a resume
request, or activate Temporal. Durable run binding and runtime resume remain
open integration work.
