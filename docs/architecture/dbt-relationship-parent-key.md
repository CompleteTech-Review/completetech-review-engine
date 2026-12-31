# dbt relationship parent key

`compareDbtRelationshipParentKey` compares normalized test nodes in caller supplied before and after manifests. A relationship node identifies its child model version and child column, and `depends_on.nodes` must resolve exactly one other model version as its parent. Its normalized `test_metadata.name` is `relationships`; `kwargs.field` is the referenced parent column. The exact IDs prevent same-named columns on other model versions from being treated as equivalent.

For a retained relationship whose child and parent targets remain stable, the analyzer checks the exact parent model ID and column for an enabled, unfiltered `unique` test before and after. It reports loss only if exactly one such declared test existed before and none exists after. A replacement test ID on that same target preserves the guarantee. A relationship that disappears or retargets is incomparable. Multiple relationships sharing a parent are assessed independently.

Disabled and filtered relationship or uniqueness tests, ambiguous targets, multiple uniqueness tests, and unsupported custom test shapes are reported as uncomparable. Both manifest inventories must be marked complete before any loss finding is emitted. Incomplete input cannot establish absence. The analyzer reports declared test coverage only: it does not determine whether a test ran or passed, and it does not infer actual duplicate data. It never invokes dbt or SQL.

Results use `model_inferred` evidence. The caller is responsible for supplying normalized records and accurate completeness declarations.
