# TestPilot property counterexample corpus (v1)

This offline corpus replays a small synthetic set of changed programs through `evaluateTestPilotPropertyFailures` to measure TestPilot attribution for Hypothesis and fast-check property runs.

The versioned fixture lives at `fixtures/evaluation/property-counterexample-corpus-v1/corpus.json` and is replayed by `packages/review/test/property-counterexample-corpus.test.ts`. External corpora, thresholds, and release gates are unchanged.

## Replay command

From the repository root:

```bash
pnpm --filter @ctr/review exec vitest run --maxWorkers=1 test/property-counterexample-corpus.test.ts
```

## Scoring rules

- Each clean case contains independent `hypothesis` (`suite-py`) and `fast-check` (`suite-ts`) suites sharing the same `propertyName` where applicable.
- Newly earned promotions are computed from the finding level delta (`rank[after] > rank[before]`). Pre-existing stronger evidence (`test_reproduced` or `runtime_verified`) is preserved and excluded from newly earned credit.
- Promotions are scored by `(caseId, findingId)` key, reporting `truePositives`, `misses`, and `falsePositives` separately.
- A negative scoring control transfers one promotion from `finding-py-roundtrip` (Hypothesis) to `finding-ts-roundtrip` (fast-check) in `colliding-property-hypothesis-confirmed-only`, leaving the total promotion count unchanged while surfacing `1` miss and `1` false positive.
- Rejected snapshots are replayed and asserted separately from clean cases, with input immutability checked on each rejection.

## Local results

| Group                               | Count | Expected newly promoted | Actual newly promoted | True positives | Misses | False positives |
| ----------------------------------- | ----: | ----------------------: | --------------------: | -------------: | -----: | --------------: |
| Clean cases                         |    10 |                       7 |                     7 |              7 |      0 |               0 |
| Negative control                    |    10 |                       7 |                     7 |              6 |      1 |               1 |
| Rejected cases (tracked separately) |     5 |                       — |                     — |              — |      — |               — |

### Clean cases

| Case ID                                        | Changed program                 | Expected newly promoted                | Pre-existing stronger (excluded)                                                  |
| ---------------------------------------------- | ------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------- |
| `colliding-property-hypothesis-confirmed-only` | `src/codec/roundtrip.{py,ts}`   | `finding-py-roundtrip`                 | —                                                                                 |
| `colliding-property-fast-check-confirmed-only` | `src/ordering/sort.{py,ts}`     | `finding-ts-sort`                      | —                                                                                 |
| `colliding-property-both-confirmed`            | `src/encoding/inverse.{py,ts}`  | `finding-py-codec`, `finding-ts-codec` | —                                                                                 |
| `superseding-pass-same-run`                    | `src/text/normalize.{py,ts}`    | `finding-ts-norm`                      | —                                                                                 |
| `superseding-pass-later-run`                   | `src/ledger/balance.{py,ts}`    | —                                      | —                                                                                 |
| `shrink-failed-not-promoted`                   | `src/parser/format.{py,ts}`     | `finding-ts-parse`                     | —                                                                                 |
| `exhausted-generation-not-promoted`            | `src/filter/order.{py,ts}`      | —                                      | —                                                                                 |
| `pre-existing-stronger-evidence-excluded`      | `src/accounting/ledger.{py,ts}` | `finding-ts-new`                       | `finding-py-ledger` (`runtime_verified`), `finding-ts-ledger` (`test_reproduced`) |
| `unattested-failure-not-promoted`              | `src/auth/expiry.{py,ts}`       | —                                      | —                                                                                 |
| `clean-all-passing-no-credit`                  | `src/merge/commutative.{py,ts}` | —                                      | —                                                                                 |

### Rejected cases

| Case ID                                      | Reason                                                     | Expected error pattern                |
| -------------------------------------------- | ---------------------------------------------------------- | ------------------------------------- |
| `rejected-stale-head`                        | Run `headSha` differs from snapshot scope `headSha`        | `scope mismatch`                      |
| `rejected-incomplete-snapshot`               | Snapshot sets `complete: false`                            | `complete`                            |
| `rejected-contradictory-counterexample-flag` | `failed_confirmed` without `counterexampleConfirmed: true` | `counterexampleConfirmed`             |
| `rejected-forbidden-example-payload`         | Attempt includes raw `counterexample` payload              | `counterexample`                      |
| `rejected-conflicting-attempt-record`        | Duplicate attempt binding with conflicting status          | `Conflicting property attempt record` |

## Limits

This corpus is offline and synthetic. It does not measure live Hypothesis or fast-check runners, external evaluation corpora (`completetech-review-evals`), or M1 regression-gate thresholds.
