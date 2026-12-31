# dbt incremental unique_key drift comparison

`compareDbtIncrementalKeyDrift` compares caller-decoded effective `unique_key` metadata for retained incremental dbt models across `base` and `head` manifest inventories. Models are matched strictly by their qualified `unique_id` (`model.<package>.<name>`), so identically named models in different packages are evaluated independently. Added and removed models are ignored.

## Input contract

Each manifest provides a `models` array of records containing:

- `unique_id`: qualified dbt model identifier (`model.<package>.<name>`, up to 512 characters).
- `resource_type` (optional): when present, must be `'model'`.
- `package_name` (optional): when present, must match the package segment of `unique_id`.
- `config_resolved` (optional): set to `false` when inherited configuration could not be resolved by the caller.
- `config` (optional or `null`): caller-resolved effective configuration containing:
  - `materialized`: effective materialization string (`null` or omitted means unavailable).
  - `unique_key`: effective column name (`string`), explicit list of column names (`readonly string[]`), `null` (explicitly absent/removed), or omitted (unavailable).
  - `unique_key_resolved` (optional): set to `false` when inherited `unique_key` could not be resolved by the caller.

Extra properties such as `raw_code`, `compiled_code`, `incremental_strategy`, `database`, or `meta` are ignored and never included in outputs.

## Supported subset and normalization

- Only models whose effective `materialized` value is `'incremental'` on both `base` and `head` are compared for key drift. Known non-incremental materializations (`table`, `view`, `ephemeral`, `materialized_view`) are skipped without findings or diagnostics.
- Equivalent scalar (`'order_id'`) and singleton list (`['order_id']`) forms normalize to the same single-column key.
- Composite key lists are deduplicated and sorted lexicographically, so reordered lists with identical membership produce no finding.
- Findings distinguish `unique-key-removed` (explicit key in `base` changed to explicit `null` in `head`) from `unique-key-changed` (different normalized column membership between `base` and `head`).
- A newly added `unique_key` on an incremental model whose `base` key was explicitly `null` is not reported as drift.

## Diagnostics and validation bounds

- Missing or unresolved configuration (`config`, `materialized`, `unique_key`, `config_resolved: false`, or `unique_key_resolved: false`) produces an `unavailable-effective-config` diagnostic rather than a definitive finding.
- Non-identifier `unique_key` entries (SQL expressions, functions, operators, or Jinja) produce an `unsupported-unique-key-expression` diagnostic with reason `'sql-expression'`. Raw expression text is never echoed in outputs.
- Materialization values outside `'incremental'` and the known non-incremental set produce an `unsupported-materialization` diagnostic rather than a definitive comparison.
- Duplicate `unique_id` values, mismatched `package_name` fields, invalid `resource_type` values, empty `unique_key` strings or arrays, manifests exceeding 5,000 models, keys exceeding 100 columns, and manifests exceeding 20,000 total key column entries are rejected.

## Limitations

- All findings and diagnostics are labeled `model_inferred`, matching DataSteward’s ceiling without CI evidence.
- This helper is internal to `@ctr/evidence`. It does not parse SQL or Jinja, resolve dbt inheritance itself, inspect warehouse rows, predict actual duplicate rows, or run `dbt`.
