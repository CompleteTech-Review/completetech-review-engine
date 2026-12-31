# dbt incremental key test fit

`compareDbtIncrementalKeyTestFit` compares caller-resolved effective unique keys and normalized test inventories for retained incremental models. It reports when a model key changes and a previously matching, enabled, unfiltered combination uniqueness test no longer covers the new exact column set. Test IDs do not establish semantics: an unchanged ID with stale columns loses coverage, while a replacement test can preserve coverage by explicitly declaring the matching semantics.

Only `kind: 'unique_combination'` tests qualify. Per-column `unique` tests are not combined into a composite guarantee. Filters, disabled tests, unresolved attachment or column semantics, tests on another model, and non-incremental models do not count. The caller supplies explicit resolved key/test semantics; this module does not parse SQL, evaluate tests, or infer test meaning from names or IDs.

Inputs cap each model and test inventory at 5,000 entries, each key/test column list at 100 entries, aggregate column entries at 20,000, identifiers at 512 characters, and column names at 128 characters. Duplicate model and test IDs and malformed values are rejected. Incomplete test inventories and unresolved tests produce diagnostics; findings require complete inventories on both sides. Output order and source test IDs are deterministic. Findings and diagnostics retain the `model_inferred` evidence ceiling.

This helper does not establish uniqueness in data, validate the caller's normalized semantics, run dbt or tests, parse warehouse metadata, or make external calls. It remains private to `@ctr/evidence` with no barrel export.
