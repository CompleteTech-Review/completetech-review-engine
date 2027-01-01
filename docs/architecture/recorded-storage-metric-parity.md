# Recorded storage metric parity

`packages/evaluation/test/recorded-storage-metric-parity.test.ts` checks that the
recorded evaluation path carries every case result needed by the offline metric
reports through PostgreSQL. The suite is opt in with `CTR_FIXTURE_TESTS=1` or
`DB_TESTS_REQUIRED=1` and uses the existing disposable PostgreSQL fixture. Its
recordings come from the local mock review path; no provider or GitHub connection
is enabled.

The synthetic corpus has a labeled finding case and a clean case. Both case IDs
are recorded for each of two model revisions. The test checks replay order
independence before storage, writes each run with `runRecordedEvaluation`, reads
completed receipts with a newly opened store, and checks the grouped and per PR
reports against the corpus labels and the deliberately seeded one finding. It
also retries each run in reverse record order and verifies the replay digest,
stored row count, and receipt are unchanged after a conflicting recording is
refused. The distinct model revisions stay in separate metric groups.

This is local evidence for synthetic recorded inputs, the current migration
chain, and the owned disposable PostgreSQL harness. It does not establish
provider execution, GitHub behavior, production database behavior, deployment
permissions, or correctness for every possible finding shape. The report
helpers still rely on their caller to provide trusted same tenant receipts and
configuration; the integration test does not authenticate a real provider or
recording source. In this workspace the suite could not reach its assertions:
the harness watchdog did not start because local PostgreSQL binaries are
unavailable. Run the opt in suite in an environment with the harness prerequisites
to establish the database round trip.
