# dbt contract enforcement

`compareDbtContractEnforcement` compares caller-decoded dbt model inventories by
`unique_id` within a shared project and target. Display names do not identify
models. The caller must supply the effective `contract.enforced` setting after
resolving inherited configuration; an absent setting is reported as unavailable
and is never guessed.

Each inventory supplies `project_id`, `target_id`, a `complete` flag, and a
`nodes` array. Each node supplies `unique_id`, `resource_type`, and resolved
`enabled`; model nodes may supply `contract.enforced` and `columns`, an array of
`{ name, data_type? }` declarations. An absent `columns` array is unknown, while
an empty array is a known empty declaration set. The helper compares models
present in both inventories and leaves removed models outside this regression
signal.

The helper reports a surviving enabled model when enforcement changes from
`true` to `false`, and reports a column when a previously typed declared field
remains present but its type is omitted. Column names are trimmed and compared
case-insensitively; types are trimmed, lowercased and whitespace-collapsed.
Column order and a changed but still present type do not count as lost type
coverage. Disabled models, unavailable enforcement settings, and missing column
metadata are returned separately. An incomplete inventory adds a diagnostic;
it does not erase a regression confirmed by matching records.

Inventories are limited to 5,000 records, each model to 1,000 columns, and the
comparison to 20,000 total columns. Results are sorted and remain
`model_inferred`: the helper only compares supplied normalized records. It does
not resolve dbt configuration itself, run dbt, read SQL or warehouse data, or
prove runtime contract enforcement.
