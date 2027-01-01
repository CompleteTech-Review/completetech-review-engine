# Recorded finish interruption coverage

`packages/evaluation/test/recorded-finish-interruption.test.ts` runs the real
replay scorer against an independently authored synthetic clean case and uses a
controlled in-memory store at the persistence boundary. It separates a
completion rejected before acceptance, a completion accepted before its response
is lost, and a cleanup attempt rejected for a stale epoch. It checks that the
cancelled invocation never returns a completed receipt, cleanup uses a fresh
five-second signal and writes `not_run` rows with null result digests and zeroed
measurements, and same-tenant/run reentry treats the stored terminal receipt as
authoritative. The accepted-success case verifies the result digest on replay;
the controlled clock advances the stale-cleanup case to timeout, then that case
reclaims with a later epoch and completes successfully.

The in-memory boundary makes response timing and lease changes deterministic. It
does not establish transaction or concurrency behavior in PostgreSQL. Atomic
outcome/result acceptance, terminal receipt durability, same-epoch idempotence,
tenant isolation and epoch fencing depend on `openEvaluationStore` and the
database transaction implementation. PostgreSQL integration tests and hosted
service behavior remain separate evidence; this test does not use persistence,
provider execution or live adapters.
