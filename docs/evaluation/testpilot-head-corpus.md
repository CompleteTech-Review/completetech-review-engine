# TestPilot head evidence companion corpus

`fixtures/evaluation/testpilot-head-corpus-v1/corpus.json` extends the standalone line-map evaluation in `docs/evaluation/test-pilot-baseline-corpus.md` by pairing the `fixtures/evaluation/test-pilot-baseline-v1/corpus.json` inputs with independently labeled head bindings, check-run inventories, and expected availability outcomes. The worker test `apps/worker/test/testpilot-head-corpus.test.ts` drives the production `assembleTestpilotHeadEvidence` function with synthetic check and coverage readers.

## Cases

| Case ID                         | Baseline input         | Checks outcome                     | Coverage outcome                   | Counts as clean |
| ------------------------------- | ---------------------- | ---------------------------------- | ---------------------------------- | --------------- |
| `seeded-overlap-mixed`          | `seeded-overlap`       | `available` (1 failure, 1 pass)    | `available` (3/5 covered, 2 unk)   | `false`         |
| `seeded-overlap-uninstrumented` | `seeded-overlap` (\*)  | `available` (1 pass)               | `available` (3/5, 1 unk, 1 ni)     | `false`         |
| `corrected-clean-head-pass`     | `corrected-clean-head` | `available` (1 pass)               | `available` (2/2 covered)          | `true`          |
| `clean-no-reports-empty`        | `clean-no-reports`     | `available` (1 pass)               | `available` (0/1 covered, 1 unk)   | `false`         |
| `stale-check-valid-coverage`    | `corrected-clean-head` | `unavailable` (`binding_mismatch`) | `available` (2/2 covered)          | `false`         |
| `foreign-report-valid-checks`   | `seeded-overlap`       | `available` (1 pass)               | `unavailable` (`binding_mismatch`) | `false`         |

(\*) `seeded-overlap-uninstrumented` overrides changed files to `src/checkout.ts:10-14` while reusing the `seeded-overlap` LCOV and Cobertura reports so line 13 (zero-hit in LCOV) stays `unknown` while line 14 (uninstrumented in both reports that contain the file) is classified as `not_instrumented`.

## Focused command and measured counts

```bash
pnpm --filter @ctr/worker exec vitest run test/testpilot-head-corpus.test.ts --maxWorkers=1
```

| Category           | Expected | Observed | True positives | Extras | Misses | Precision | Recall |
| ------------------ | -------- | -------- | -------------- | ------ | ------ | --------- | ------ |
| Test memberships   | 12       | 12       | 12             | 0      | 0      | 1.00      | 1.00   |
| `unknown` lines    | 4        | 4        | 4              | 0      | 0      | 1.00      | 1.00   |
| `not_instrumented` | 1        | 1        | 1              | 0      | 0      | 1.00      | 1.00   |

Every case preserves `evidenceLevel: 'model_inferred'`. In `stale-check-valid-coverage` only `checks` becomes unavailable while valid coverage remains available; in `foreign-report-valid-checks` only `coverage` becomes unavailable while valid checks remain available. Neither unavailable case counts as clean. Negative self-checks verify that omitting a case, changing a test ID label, or swapping `unknown` with `not_instrumented` registers misses or extras.

## Scope and limits

These counts describe only this offline synthetic fixture and `assembleTestpilotHeadEvidence`. Authorization, live GitHub Checks API reads, customer test execution, trusted report provenance, runtime workflow registration, and authoritative per-agent production evaluation floors remain outside this fixture and require owner decisions and integration work.
