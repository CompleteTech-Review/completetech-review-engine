# dbt classified persistence corpus v1

The five synthetic cases in
`fixtures/evaluation/dbt-classified-persistence-corpus-v1/corpus.json` replay
[`projectDbtRetentionMaterializationPaths`](../architecture/dbt-retention-materialization-paths.md)
against independently written witness labels. A witness requires a classified source
path through an intermediate model with an observed change from `ephemeral` to
`table` or `incremental`.

| Case                   | Expected result                                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `seeded-branches`      | Two witnesses for the financial orders source. `daily` becomes a table and `history` becomes incremental. The sibling view and existing table stay unchanged.                                  |
| `corrected-branches`   | The same graph yields no witnesses when `daily` becomes a view and `history` stays ephemeral.                                                                                                  |
| `tied-routes`          | Balances and contacts converge on `accounts`. Each source keeps its own classifications. Both witnesses take the lexicographically first route through `east`, even when `west` appears first. |
| `package-twins`        | Both packages have a `stage` model and an `orders` source. Only `model.billing.stage` becomes incremental.                                                                                     |
| `missing-observations` | Contacts lacks a materialization observation and balances lacks a source classification. The replay checks for zero witnesses separately and excludes this case from scoring.                  |

## Replay and local scores

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-classified-persistence-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Each observed witness can consume one expected label in its case. Matching requires
the full changed model, intermediate model and source IDs, the ordered path, sorted
classification IDs, classification inventory ID and `model_inferred` evidence level.
A source with two classifications contributes one witness. A duplicate counts as an extra.

The four scored cases produced **5 true positives, 0 extras and 0 misses**.
Local precision was 5 / (5 + 0 extras) = **1.00** and recall was
5 / (5 + 0 misses) = **1.00**. In separate checks on `tied-routes`, substituting
the contacts classifications or the route through `west` for the balances label
left one match, one extra and one miss in each run.

These results measure supplied metadata only. They establish neither that dbt ran
nor that data was copied, retained or deleted. The local replay leaves the external
evaluation repository and regression policy unchanged and sets no DataSteward quality floor.
