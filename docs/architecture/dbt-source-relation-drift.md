# dbt source relation drift comparison

`compareDbtSourceRelationDrift` detects physical relation retargeting hidden behind a stable logical dbt source `unique_id` across `base` and `head` caller-resolved source inventories. Sources are matched strictly by qualified `unique_id` (`source.<package>.<source_name>.<table_name>`) using the same identifier format, `resource_type`, `package_name`, duplicate, and 5,000-source bounds as `dbt-source-freshness`. Matching table names in different packages are evaluated independently, and non-retained sources (such as logical renames) are ignored.

## Supported inputs

- Complete caller-resolved `base` and `head` source inventories containing caller-normalized `database`, `schema`, and `identifier` strings for each source record.
- `complete: false` on either inventory marks a partial catalog. All records are still validated, a `partial-catalog` diagnostic is emitted for the partial side, and drift findings are suppressed.
- `relation_resolved: false` on a retained source emits an `unresolved-relation` diagnostic for that side and skips component comparison for that source.
- For resolved retained sources, `database`, `schema`, and `identifier` are compared independently by exact string equality using caller-normalized names.
- Missing (`undefined` or `null`) components emit `missing-relation-component`, and values containing unresolved template or environment substitutions (`{{`, `{%`, or `${`) emit `unresolved-env-substitution`. Unresolved components are excluded from drift findings without blocking comparison of the remaining resolved components on the same source.
- Findings and diagnostics are sorted deterministically so reordered inputs yield identical output.

## Evidence level and redaction

- All findings and diagnostics are labeled `model_inferred`.
- Findings report only `source_id` and the changed `component` name (`database`, `schema`, or `identifier`). Diagnostics report only `side`, `reason`, and optional `source_id` and `component`.
- Actual database, schema, identifier, template, SQL, and connection values are never included in outputs.

## Limitations

- This helper is internal to `@ctr/evidence`.
- It performs no case folding, identifier unquoting, warehouse dialect normalization, YAML/Jinja parsing, or SQL interpretation.
- It does not connect to a warehouse, run dbt, or establish that data moved or was queried.
