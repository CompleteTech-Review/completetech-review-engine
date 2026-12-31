# dbt test attachment scope corpus v1

The [hand-labeled fixture](../../fixtures/evaluation/dbt-test-attachment-scope-corpus-v1/corpus.json)
keeps three logical tests in every revision of one fictional shop project. Each test
provides its attachment for `compareDbtTestColumnScope`. Its attached model and
`otherModelIds` form its direct dependency list for `compareDbtTestDependencyRemoval`.
All tests are enabled and resolved. The model and source graph is shared across revisions.

| Case                                | Change                                                                                                                          | Expected loss   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `column-to-model`                   | `orders.key` moves from `orders.customer_id` to model scope. All direct edges stay intact.                                      | Column only     |
| `one-direct-edge-removed`           | `refunds.reconcile` drops its direct orders edge. It still targets refunds and customers, and `orders.key` still covers orders. | Dependency only |
| `both-losses`                       | Compare the original revision to the result of both edits.                                                                      | One of each     |
| `clean-reorder`                     | Reverse the two additional model references.                                                                                    | None            |
| `clean-move-with-indirect-ancestry` | Change the manifest ID of `customers.key` while keeping its logical identity and scope.                                         | None            |
| `clean-restoration`                 | Restore the original column scope and direct edge.                                                                              | None            |

The same `customer_id` column and equivalence key on customers cannot protect
the orders column. The indirect path from the reconciliation test through refunds
to orders survives every edit, including the direct edge removal.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-test-attachment-scope-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

All five Vitest tests passed. The replay maps manifest test IDs in removal results
to logical IDs from the head revision. It matches each label once within its case
by logical test ID, model ID and loss details. Column labels include the original
column and change kind. Dependency labels include surviving model dependencies
and the logical tests still covering the affected model.

| Loss              | True positives | Extras | Misses |  Precision |     Recall |
| ----------------- | -------------: | -----: | -----: | ---------: | ---------: |
| Column scope      |              2 |      0 |      0 | 2/2 = 1.00 | 2/2 = 1.00 |
| Direct dependency |              2 |      0 |      0 | 2/2 = 1.00 | 2/2 = 1.00 |

Each loss appears once in isolation and once in the combined case. Substituting
`customers.key` for the expected logical ID in that case gave each comparison
zero matches, one extra and one miss (precision 0/1, recall 0/1). Duplicating
the isolated dependency observation gave precision 1/2 and recall 1/1.

These local `model_inferred` results cover only the two helpers on synthetic
metadata. The replay runs no dbt jobs, SQL, warehouse queries or specialist
reviews. The external evaluation corpus, DataSteward quality floor and regression
gate remain outside this replay.
