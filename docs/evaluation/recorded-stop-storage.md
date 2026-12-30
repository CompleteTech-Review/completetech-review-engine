# Recorded stop storage verification

`packages/evaluation/test/recorded-stop-storage.integration.test.ts` uses the
owned disposable PostgreSQL fixture and the real `openEvaluationStore`. Its
transaction wrapper waits for `begin` to commit a claim before aborting, then
checks the durable receipt and case rows through the store and test administrator
connection. The cancelled run has null metrics, one `not_run` row per case, null
result digests, and zero token usage. Retrying the same tenant and run ID returns
the terminal cancelled receipt; the stored run remains cancelled.

The same test advances a controlled `performance.now()` clock immediately after
a real claim to exercise deadline finalization without sleeping. It verifies the
timed out receipt and its retry, then completes a separate fresh run ID as a
successful control. It does not test abandoned lease recovery, call a provider,
or alter migrations.

This is designed as offline evidence against the locally owned disposable
PostgreSQL fixture. The fixture could not start in this environment because no
PostgreSQL binaries are installed (`pg_config` and `CTR_TEST_PG_BINDIR` are
unavailable), so the database assertions remain unverified here. A successful
fixture run does not establish production authorization or live provider
execution. Hosted PostgreSQL/Temporal/S3 integration checks remain for GitHub CI.
