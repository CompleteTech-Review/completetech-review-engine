# dbt model alias collisions

`detectDbtModelAliasCollisions` compares complete before and after inventories of dbt models using stable `unique_id` values. Each record supplies the caller-resolved enabled state, materialization and database, schema and identifier components. A model participates only when enabled, non-ephemeral and all three relation components are resolved. Duplicate IDs are rejected as ambiguous inventory identity.

Relation identity is the exact tuple of the three supplied strings. The helper does not parse Jinja, derive aliases, trim or case-fold identifiers, or apply adapter-specific quoting rules. Callers must supply normalized resolved components consistently. Quoted components are preserved verbatim. When a component is unresolved, the model is omitted from relation comparison because the helper cannot establish its physical relation.

The output contains sorted pairs of distinct models that share a relation after the change but did not share that exact relation before. This pair comparison reports new co-owners even when the relation was already shared by other models. Inputs are capped at 5,000 models per inventory; emitted pairs are capped at 20,000, and `omitted_pair_count` reports pairs beyond the deterministic cap. Results are labeled `model_inferred`: they describe the supplied inventories and do not establish warehouse state or that dbt ran.
