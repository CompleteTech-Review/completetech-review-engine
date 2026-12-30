# dbt test coverage loss

`compareDbtTestCoverageLoss` compares caller supplied before and after dbt node and source inventories and explicit classified model IDs. It compares test nodes by stable `unique_id` and their direct `depends_on.nodes` references. A test is removed from a model's observed coverage when the test disappears or remains but no longer references that model. A different test ID referencing the model is reported as remaining coverage; `loses_all_tests` is true only when the after inventory contains no observed direct test references for that retained model.

Only caller selected models present in both inventories receive a comparison. Models removed from the after inventory are omitted, and unclassified neighbors never become result models. Multi-model tests can be retained for one model while removed for another. Results and diagnostics are sorted and deduplicated for stable output.

The helper applies `projectDbtModelLineage` input bounds and validation to both inventories and preserves its unresolved-node, incomplete-input, cycle and traversal-limit diagnostics for selected models. Test nodes with missing dependency arrays produce incomplete-input diagnostics for each selected retained model because the inventory cannot establish their coverage. Unresolved direct test references produce unresolved-node diagnostics scoped to the selected model they reference.

All output is `model_inferred` graph evidence. It cannot establish that tests ran, passed, were current, or satisfy any policy or compliance requirement. The caller supplies classification selection and complete inventories. This helper does not run dbt, inspect SQL or infer classification rules.
