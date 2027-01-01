# dbt test grouping loss

`compareDbtTestGroupingLoss` compares two caller supplied, normalized inventories of dbt data tests. It reports dimensions removed from a retained test when the caller confirms that both grouping interpretations are understood. It does not invoke dbt, inspect SQL, evaluate rows, or change admission.

Each test is matched by a stable logical `testId` and `modelId`, then constrained by test `kind` and `testedColumn`. Grouping columns are treated as a set, so key order does not create a change. A result includes only lost dimension names and the post-change test file and line; it contains no row values. Caller-assigned logical identities let generated dbt test IDs change without losing the comparison, while model identity prevents tests on different models from being conflated.

Grouping has three explicit states: `columns` for a resolved list, `omitted` when the caller established that `group_by_columns` is absent, and `unsupported` when dynamic or otherwise unrecognized arguments prevent safe interpretation. Findings require `groupingSemanticsConfirmed` on both versions. Unsupported and unconfirmed records are returned as uncomparable. A test absent from a complete head inventory is treated as removed and is not reported as a retained grouping regression. An incomplete inventory returns an inventory-level uncomparable reason instead, so missing evidence is never mistaken for omitted grouping.

Grouping data tests by dimensions checks each subgroup independently. Without those dimensions, an aggregate test can succeed while a failing subgroup is hidden by passing rows elsewhere. This comparison identifies the lost checks; it does not establish whether any subgroup currently fails.

Evidence is `model_inferred`: the result depends on normalized caller input and is not evidence that dbt ran or SQL was evaluated.
