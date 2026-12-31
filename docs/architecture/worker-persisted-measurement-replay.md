# Worker persisted measurement replay evidence

The worker mock executor starts a runtime measurement only after its persisted
tenant, run, head and review identity pass the executor's trusted binding check.
It finishes once the storage operation returns or throws. A committed receipt is
classified using its persisted replay flag: a newly completed review records
`completed`, while a fresh executor reading the same receipt records `replayed`.
The existing bounded outcome vocabulary and duration measurement stay unchanged.

`apps/worker/test/worker-persisted-measurement-replay.test.ts` runs the owned
disposable PostgreSQL fixture from `packages/db` when
`CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` is set. Its recording measurement
double observes a blocking review commit, a replay from a newly constructed
executor, a binding rejected before measurement begins, and an injected evidence
write failure that rolls the transaction back. It also makes `finish` throw during
a separate completed execution and checks the durable rows are still committed.
Canary tenant, repository, pull request, head, run and binding strings are checked
against the captured measurement calls.

This is local behavioral evidence for classification and failure isolation at the
executor seam. The disposable PostgreSQL server and synthetic rows do not verify
an OTLP collector, worker process startup or shutdown, production configuration,
delivery under process loss, production privacy controls, or SLO compliance. The
test remains skipped unless the existing owned fixture flag is enabled.
