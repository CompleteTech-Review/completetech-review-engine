# dbt incremental update column loss comparison

`compareDbtIncrementalUpdateColumnLoss` compares caller-decoded effective merge update column sets for retained incremental dbt models across `base` and `head` manifest inventories. Models are matched strictly by their qualified `unique_id` (`model.<package>.<name>`), so identically named models in different packages are evaluated independently. Added and removed models are ignored.

## Input contract

Each manifest provides a `models` array of records containing:

- `unique_id`: qualified dbt model identifier (`model.<package>.<name>`, up to 512 characters).
- `resource_type` (optional): when present, must be `'model'`.
- `package_name` (optional): when present, must match the package segment of `unique_id`.
- `source_ref` (optional or `null`): relative source reference path (up to 512 characters, no leading `/` or `.`/`..` segments) echoed with `evidenceLevel: 'model_inferred'` in `source_refs`.
- `config_resolved` (optional): set to `false` when inherited configuration could not be resolved by the caller.
- `config` (optional or `null`): caller-resolved effective configuration containing:
  - `materialized`: effective materialization string (`null` or omitted means unavailable).
  - `incremental_strategy`: effective strategy string (`'merge'` is supported; `null` or omitted means unavailable).
  - `incremental_strategy_resolved` (optional): set to `false` when inherited strategy could not be resolved.
  - `adapter_behavior_resolved` (optional): set to `false` when adapter-specific merge behavior could not be resolved.
  - `unique_key`: effective column name (`string`), explicit list of column names (`readonly string[]`), `null` (explicitly absent), or omitted (unavailable).
  - `unique_key_resolved` (optional): set to `false` when inherited `unique_key` could not be resolved.
  - `merge_update_columns` (optional or `null`): effective allowlist of updated columns.
  - `merge_update_columns_resolved` (optional): set to `false` when inherited `merge_update_columns` could not be resolved.
  - `merge_exclude_columns` (optional or `null`): effective denylist of excluded columns.
  - `merge_exclude_columns_resolved` (optional): set to `false` when inherited `merge_exclude_columns` could not be resolved.
- `output_columns` (optional or `null`): actual caller-resolved output columns for the model.
- `output_columns_resolved` (optional): set to `false` when output columns could not be resolved.
- `classified_columns` (optional or `null`): caller-resolved classified column names.
- `classified_columns_resolved` (optional): set to `false` when classification metadata could not be resolved.

Extra properties such as `raw_code`, `compiled_code`, `database`, `schema`, or `meta` are ignored and never included in outputs.

## Supported subset and normalization

- Only models whose effective `materialized` value is `'incremental'` and `incremental_strategy` is `'merge'` on both `base` and `head` are compared. Known non-incremental materializations (`table`, `view`, `ephemeral`, `materialized_view`) are skipped without findings or diagnostics.
- Equivalent scalar (`'order_id'`) and singleton list (`['order_id']`) `unique_key` forms normalize to the same single-column key. Composite keys and column lists are deduplicated and sorted lexicographically.
- Effective updated column sets are computed against actual `output_columns`:
  - `include` mode (`merge_update_columns` set): intersection of `output_columns` and `merge_update_columns`.
  - `exclude` mode (`merge_exclude_columns` set): `output_columns` minus `merge_exclude_columns`.
  - `all` mode (neither list set): all `output_columns`.
- Equivalent include and exclude forms produce identical updated column sets and no findings.
- A `classified-column-update-lost` finding is emitted when a non-key column that is classified in `base`, updated in `base`, and still present in `head.output_columns` is no longer in `head`'s updated column set.
- Renamed or removed columns (absent from `head.output_columns`), key-only changes, and non-classified columns produce no finding.

## Diagnostics and validation bounds

- Missing or unresolved configuration (`config`, `materialized`, `incremental_strategy`, `unique_key`, `output_columns`, `classified_columns`, or any `*_resolved: false` flag including `adapter_behavior_resolved: false`) produces an `unavailable-effective-config` diagnostic.
- Setting both `merge_update_columns` and `merge_exclude_columns` on the same revision produces a `conflicting-merge-column-lists` diagnostic.
- Missing (`null`) or changed `unique_key` values across `base` and `head` produce an `unstable-unique-key` diagnostic rather than a definitive comparison.
- Materialization values outside `'incremental'` and the known non-incremental set produce `unsupported-materialization`; strategies other than `'merge'` produce `unsupported-incremental-strategy`.
- Non-identifier entries (SQL expressions, functions, operators, or Jinja) produce `unsupported-column-expression` without echoing raw expression text.
- Duplicate `unique_id` values, mismatched `package_name` fields, invalid `resource_type` values, invalid `source_ref` paths, empty `unique_key`/merge list strings or arrays, manifests exceeding 5,000 models, keys exceeding 100 columns, column lists exceeding 1,000 entries, and manifests exceeding 20,000 total column entries are rejected.

## Limitations

- All findings, diagnostics, and source references are labeled `model_inferred`, matching DataSteward’s ceiling without CI evidence.
- This helper is internal to `@ctr/evidence`. It does not parse SQL or Jinja, resolve dbt inheritance itself, inspect warehouse rows, execute `dbt`, or make policy decisions.
