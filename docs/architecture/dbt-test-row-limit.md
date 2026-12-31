# dbt test row limit reachability

`compareDbtTestRowLimits` extends the classified model test coverage review by comparing caller-normalized `before` and `after` dbt inventories for retained data tests whose explicit row limit now prevents them from reaching their configured failure threshold.

## Scope and model

- Only caller-selected `classifiedModelIds` present as `model` nodes in both inventories are analyzed.
- Only data tests retained by stable `unique_id` with direct `depends_on.nodes` references to that classified model in both inventories are compared.
- Proof is restricted to non-negative integer comparisons (`>`, `>=`, `=`, `!=`, `<`, `<=`) against the number of rows returned after limiting (`kind: 'returned_row_count'`), over the closed integer interval `[0, cap]` (or `[0, +∞)` when `state: 'unlimited'`).
- A `row-limit-prevents-failure` finding is emitted when failure was reachable in `before` and is impossible in `after` under an explicit `state: 'limited'` cap, reporting `model_id`, `test_id`, `comparator`, `threshold`, `cap`, and `previous_limit`.

## Inconclusive cases

The helper does not guess when evidence is incomplete or outside the supported proof domain:

- Custom or missing failure calculations emit `custom-failure-calculation`.
- Ambiguous predicates emit `ambiguous-predicate`.
- Unknown or missing effective limits emit `unknown-limit`.
- Test nodes with missing `depends_on.nodes` emit `missing-dependency-evidence`.
- `projectDbtModelLineage` validation and diagnostics (`unresolved-node`, `cycle`, `incomplete-input`, `traversal-limit`) are preserved.

## Assumptions and limits

- All outputs carry `evidenceLevel: 'model_inferred'`.
- This helper does not evaluate SQL, parse Jinja macros, resolve warehouse semantics, or invoke dbt.
- The caller is responsible for supplying normalized effective limits, explicit count-based failure calculations, classification selection, and complete inventories.
- A finding proves only that the modeled row cap makes the modeled integer comparison unreachable; it does not imply tests ran, passed, or failed in CI.
