# Classified model dbt test coverage corpus v1

This synthetic, hand-labeled corpus replays `compareDbtTestCoverageLoss` (`1.0.0`)
on normalized dbt manifest pairs stored in
`fixtures/evaluation/classified-model-test-corpus-v1/corpus.json`. It contains no
SQL, row data, warehouse credentials, or production data, and it does not run dbt
or query a warehouse. Case IDs and expected labels are versioned under `1.0.0`;
make incompatible changes under a new corpus version.

The six replay cases cover:

- `direct-test-removed`: preserves `model.shop.customer_pii` while removing its
  only direct test (`test.shop.customer_pii_not_null`).
- `test-redirected-to-other-model`: redirects `test.shop.orders_shared` from
  `model.shop.orders_pii` to `model.shop.orders_summary`.
- `substitute-test-retained`: removes `test.shop.account_profile_old` while
  retaining substitute test `test.shop.account_profile_substitute` on
  `model.shop.account_profile`.
- `removed-classified-model`: removes `model.shop.legacy_events` from the
  `after` manifest while leaving `model.shop.active_events` covered.
- `unresolved-test-dependency`: keeps a direct test referencing an absent node
  (`model.shop.missing_dim`) while resolving declared source
  `source.shop.raw_ledger`.
- `incomplete-dependency-inventory`: keeps a test with omitted `depends_on`
  (`test.shop.consent_log_incomplete`) as `incomplete-input` diagnostics on both
  sides without recording it as a confirmed coverage loss in `removed_test_ids`.

One rejected case (`duplicate-classified-model-id`) verifies that duplicate
entries in `classifiedModelIds` throw `invalid dbt test coverage input`.

## Local command

From the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/classified-model-test-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring

Model outcomes are matched to expected labels one to one as multisets using the
tuple `(model_id, sorted removed_test_ids, sorted remaining_test_ids,
loses_all_tests, evidenceLevel)`. Diagnostics are matched one to one using
`(side, code, model_id, node_id, cycle)`. Precision is `TP / (TP + FP)` and
recall is `TP / (TP + misses)`, with explicit denominators; an empty denominator
yields `null`. Changing `loses_all_tests` on `direct-test-removed` produces one
false positive and one miss (`precision = 0`, `recall = 0`), and duplicating an
observation in `test-redirected-to-other-model` consumes its label only once
(`precision = 2/3`, `recall = 1`).

Baseline counts on v1:

- All model outcomes: 7/7 precision (denominator 7), 7/7 recall (denominator 7).
- Complete losses (`loses_all_tests: true`): 2/2 precision, 2/2 recall.
- Partial or clean outcomes (`loses_all_tests: false`): 5/5 precision, 5/5 recall.
- All diagnostics: 4/4 precision (denominator 4), 4/4 recall (denominator 4).
  - `unresolved-node`: 2/2 precision, 2/2 recall.
  - `incomplete-input`: 2/2 precision, 2/2 recall.

## Scope and limits

This measures only the offline deterministic `compareDbtTestCoverageLoss` helper
on synthetic manifest pairs. It does not execute dbt, query a warehouse, inspect
SQL, evaluate the DataSteward model or specialist prompt, update the companion
`completetech-review-evals` repository, or set per-agent quality floors or CI
regression gates. Those remain open for the owner and downstream work.
