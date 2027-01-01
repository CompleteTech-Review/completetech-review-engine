# Stored manifest gate replay

`packages/evaluation/test/stored-manifest-gate-replay.test.ts` closes the PostgreSQL storage gap noted in [`recorded-gate-roundtrip.md`](recorded-gate-roundtrip.md). It uses the owned disposable PostgreSQL fixture from `recorded-run.integration.test.ts` (`CTR_FIXTURE_TESTS` or `DB_TESTS_REQUIRED`) to persist baseline and candidate mock runs with `runRecordedEvaluation`, reopens the evaluation store over a fresh `TenantDatabase` connection pool, recovers the committed receipts through the supported replay path, and feeds them to `evaluateManifestRegressionMatrix` with independently bound manifest revisions `manifest-1` and `manifest-2`.

## Covered paths

- **Passing pair**: distinct persisted `runId` values carry the same clean and expected blocker mock recordings. After reopening and replaying, `evaluateManifestRegressionMatrix` accepts the pair under a test-only `maxPrecisionDecline` policy of `0.01`.
- **Clean-case false positive**: the candidate recording introduces an `eval(input);` finding on the clean case. Real replay scoring increases `falsePositives` above the baseline, and the matrix returns `status: 'failed'` with entry status `regressed`.
- **Wrong binding**: supplying the passing candidate receipt alongside a binding computed from the regressed candidate receipt digest fails closed with `status: 'failed'` and entry status `missing_evidence`.
- **Identical replay**: replaying each completed run through the reopened store returns `replayed: true`, preserves `runId`, `evidenceDigest`, and result counts, matches `openEvaluationStore(reopenedDatabase).read(...)`, and leaves row counts at 3 runs and 6 case results in PostgreSQL.

## Replay command

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/evaluation exec vitest run test/stored-manifest-gate-replay.test.ts
```

When PostgreSQL binaries live outside `PATH`, set `CTR_TEST_PG_BINDIR` to the directory containing `initdb` and `postgres`.

## Evidence limits

- This suite runs against the owned disposable PostgreSQL fixture with synthetic source snippets and the local mock review pipeline (`runMockReview`).
- When neither `CTR_FIXTURE_TESTS` nor `DB_TESTS_REQUIRED` is set, the suite is skipped cleanly.
- Environments without PostgreSQL binaries or Docker (including offline sandboxes without `initdb`/`postgres` or `CTR_TEST_PG_BINDIR`) cannot execute the database assertions; those assertions remain for GitHub CI.
- It uses a test-only regression policy (`{ version: 1, maxPrecisionDecline: 0.01 }`) and does not modify CI configuration, database schema, external evaluation repositories, or production regression thresholds.
- It does not execute live model providers, access GitHub, or authenticate external manifest provenance.
