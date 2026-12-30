# DataSteward deterministic baseline corpus v1

This synthetic, hand-labeled corpus replays `projectDbtModelLineage` (`1.0.0`) on
normalized dbt manifest inputs stored in
`packages/evidence/test/fixtures/evaluation/data-steward-baseline-v1/corpus.json`.
It contains no SQL, row data, warehouse state, or production data, and it does not
run dbt. Case IDs and expected labels are versioned under `1.0.0`; make
incompatible changes under a new corpus version.

The six projection cases cover:

- `simple-dependency-chain`: a two-hop chain from `model.shop.orders_mart` through
  `model.shop.stg_orders` to `source.shop.raw_orders`.
- `branching-consumers`: a shared staging model feeding two consumers, one with an
  additional direct source edge.
- `unrelated-model`: an unchanged billing model with a source and a changed
  marketing model with an explicitly empty `depends_on.nodes` array alongside a
  changed core model.
- `changed-dependency-before` and `changed-dependency-after`: a revenue model
  changing from a direct dependency on `source.finance.legacy_ledger` to a derived
  dependency on `source.finance.ledger_v2` through `model.finance.stg_ledger_v2`.
- `unresolved-and-incomplete-input`: an unresolved source reference
  (`unresolved-node`), a model missing `depends_on` (`incomplete-input`), and an
  explicitly empty dependency array (no diagnostic, no path).

One rejected case (`unsupported-changed-resource-type`) checks that a changed ID
pointing to a non-`model` resource type throws `invalid dbt manifest input`.

## Local command

From the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/data-steward-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring

Observations are matched to expected labels one to one as multisets, so duplicate
observations cannot consume the same label twice. Precision is `TP / (TP + FP)` and
recall is `TP / (TP + misses)`, with explicit denominators reported for each group;
an empty denominator yields `null`.

`projectDbtModelLineage` does not emit a separate `direct`/`derived` field. It
labels every path `evidenceLevel: 'model_inferred'` and encodes hop count solely in
`node_ids`. The replay derives `direct` (`node_ids.length === 2`) and `derived`
(`node_ids.length > 2`) from `node_ids` and compares the full tuple
`(model_id, source_id, node_ids, evidenceLevel, relationship)`. Changing a single
expected relationship label produces one false positive and one miss (`precision = 0.5`,
`recall = 0.5` on the two-path chain case).

Baseline counts on v1:

- Direct paths: 4/4 precision (denominator 4), 4/4 recall (denominator 4).
- Derived paths: 4/4 precision (denominator 4), 4/4 recall (denominator 4).
- All lineage paths: 8/8 precision (denominator 8), 8/8 recall (denominator 8).
- Diagnostics: 2/2 precision (denominator 2), 2/2 recall (denominator 2).

## Scope and limits

This measures only the offline deterministic `projectDbtModelLineage` helper on
synthetic manifest records. It does not execute dbt, inspect SQL, access data, or
evaluate data classification, retention, deletion paths, the model, the full
DataSteward specialist, the companion `completetech-review-evals` repository,
per-agent quality floors, or CI regression gates. Those remain open for the owner
and downstream work.
