# Recorded stop report denominators

`packages/evaluation/test/recorded-stop-report-denominators.integration.test.ts`
records a completed evaluation whose clean case has a known false positive, then
records a separate run cancelled after its store claim. It reads the terminal
receipts from the real evaluation store, retries both run IDs to obtain exact
replays, and supplies the resulting inventory to `groupedReceiptReport`,
`disciplineBlockingPrecision`, and `disciplinePresetRates`.

The assertions check that the cancelled run remains listed as incomplete and
adds no completed cases, blocking findings, clean cases, or false blocks. Exact
replays deduplicate, shuffled inventories produce the same reports, and an
inventory containing only the stopped receipt has zero completed runs and cases,
null grouped metrics, and empty discipline rows. The completed recording's
false-positive and false-block denominators therefore remain unchanged when the
stopped receipt is present.

Locally, the test was invoked with `CTR_FIXTURE_TESTS=1` and Vitest limited to one
worker. The test reached fixture startup but could not run its assertions because
the disposable PostgreSQL watchdog reported `spawn: unavailable` during startup.
The default invocation also confirmed that this owned fixture suite is skipped
unless `CTR_FIXTURE_TESTS` or `DB_TESTS_REQUIRED` is set. These results are local
fixture availability evidence; the receipt and report assertions still require
a host with the owned PostgreSQL fixture prerequisites.
