# DataGuard migration expression rebinding corpus v1

`fixtures/evaluation/migration-expression-rebinding-corpus-v1/corpus.json` contains
seven fictional migrations for `billing.rates`. Each case gives both evaluators
the same complete before and after inventories, explicit renames and migration
coordinates. Every retained column stays non-nullable with type ID `int32`.
The replay checks this invariant. The evaluators compare caller-supplied
expression identities. The fixture stores opaque identifiers and no SQL bodies.

## Hand-labeled cases

| Case                    | Expected default changes | Expected generation changes | What changes                                                                                                      |
| ----------------------- | -----------------------: | --------------------------: | ----------------------------------------------------------------------------------------------------------------- |
| `coordinated-change`    |                        1 |                           1 | The base price switches from a constant to a function and the stored charge gets a new expression.                |
| `changed-after-renames` |                        1 |                           1 | The minimum and virtual estimate both acquire new names and new expression identities.                            |
| `swapped-defaults`      |                        2 |                           0 | Peak and off-peak defaults trade places. The spread stays unchanged.                                              |
| `swapped-generators`    |                        0 |                           2 | Retail and bulk prices exchange virtual expressions. The base default stays unchanged.                            |
| `stable-renames`        |                        0 |                           0 | The same two renames preserve the original default and generation identities.                                     |
| `storage-transition`    |                        0 |                           0 | The charge switches from stored to virtual. Its digest also changes, but generation drift requires a stable mode. |
| `corrected-revision`    |                        0 |                           0 | The final inventory restores both original bindings from the coordinated change.                                  |

## Local replay

With Node 24 and dependencies installed, run from the repository root.

```sh
pnpm --filter @ctr/evidence exec vitest run test/migration-expression-rebinding-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches each diagnostic to one label within its case and evaluator
by code, schema, table, column and any rename target. Default labels include
both kinds and canonical IDs. Generation labels include both modes, digests and
normalization versions. The generated diagnostics omit digests, so the replay
looks up each side in the inventory by its full column identity, following
`renamedTo` on the new side. It checks every diagnostic's sorted paths and line
numbers against the independent `sourceAttribution` label and verifies each
result's `1.0.0` validator version and `static_tool` evidence ceiling.

All 11 tests passed locally. Precision is TP / (TP + FP) and recall is
TP / (TP + FN). Each evaluator ran on all seven cases.

| Evaluator                                  |  TP |  FP |  FN | Precision | Recall |
| ------------------------------------------ | --: | --: | --: | --------: | -----: |
| `analyzeMigrationColumnDefaultExpression`  |   4 |   0 |   0 |      1.00 |   1.00 |
| `analyzeMigrationGeneratedExpressionDrift` |   4 |   0 |   0 |      1.00 |   1.00 |

In separate negative controls, a wrong canonical ID, schema, digest or rename
target each caused one extra finding and one miss. Repeating one label in the
two-generator swap left only one match, reducing both scores to 0.50 for that
case. These controls do not contribute to the table.

These results cover only the two offline helpers on synthetic inputs. No
migration ran and no database state or external corpus was verified. DataGuard
quality floors and regression policy remain open for the project owner.
