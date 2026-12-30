# dbt explicit model disablement

`compareDbtDisabledModels` compares caller decoded normalized inventories using stable dbt `unique_id` values. Project and target IDs must match, and a model is reported only when the base record is enabled and the head record is explicitly disabled. Models absent from head are listed separately as missing; a model already disabled in base is not a new disablement. Duplicate IDs, invalid enabled values and resource type changes are rejected as contradictory inventory records.

The `enabled` field must come from resolved dbt configuration. This helper does not evaluate Jinja or infer configuration from project source. For each newly disabled model, directly dependent enabled models are listed in sorted unique ID order only when every head model has complete `depends_on.nodes` data. Otherwise the dependent list is empty and an incomplete dependency diagnostic is returned, since the inventory cannot establish a complete list.

Results are labeled `model_inferred` and describe supplied normalized records only. The helper does not run dbt, access a database, alter source reachability, inspect data or make classification decisions.
