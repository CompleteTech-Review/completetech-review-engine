# dbt accepted_values expansion comparison

`compareDbtAcceptedValuesExpansions` is an internal, bounded, offline comparison of caller-decoded dbt `accepted_values` tests. Inputs are revision objects with a `tests` array. Each supported test has a generated `testId`, `testName: 'accepted_values'`, independently resolved `modelId` and `column`, literal `values`, `resolved: true`, and optional boolean `quote`. Generated IDs are ignored because dbt can derive them from changing arguments. Model and column identity plus quote mode form the comparison contract.

Values are compared as sets, so order and duplicate entries do not affect results. JSON scalar types remain distinct (`"1"` differs from `1`); callers may also pass explicit `{ type, value }` scalar records when preserving a decoded type. Findings contain model and column identities and an addition count, never literal values. A removal and addition in one revision pair still reports the addition. Identical column names on different resolved models are independent.

Malformed, unsupported, unresolved, oversized or cyclic inputs produce `status: 'incomplete'` with one `incomplete-input` diagnostic and no partial findings. More than one accepted_values test on a model and column makes effective coverage uncertain and also produces an incomplete result. Missing contracts are not treated as clean comparisons. A complete result with no diagnostics means only that the supplied supported records showed no expansion.

All evidence is capped at `model_inferred`. The helper does not parse dbt projects or macros, run dbt, establish effective SQL behavior, or claim that tests executed. The caller must supply decoded and independently resolved records; macro resolution and overlapping test semantics remain open limitations.
