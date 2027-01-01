# dbt model materialization comparison

`compareDbtModelMaterialization` compares caller-decoded effective materialization settings for retained dbt models. Models are matched by their package-qualified `model.<package>.<name>` unique ID, so equal names in different packages remain independent. Added and removed IDs are ignored. Duplicate IDs, malformed IDs, inconsistent package or name attribution, invalid settings, and manifests over 5,000 models are rejected.

The confirmed transition set is `table`, `view`, or `incremental` to `ephemeral`, and the reverse. Findings retain the exact prior and current materialization, model ID, package and model name, and carry `model_inferred` evidence. Custom materializations are reported as unsupported diagnostics. Disabled models and models without resolved effective materialization settings are also diagnosed and excluded from findings. Results are sorted by model ID and do not depend on manifest ordering.

The helper consumes resolved metadata only. It does not parse SQL or project configuration, resolve inheritance, run dbt, inspect a warehouse, or claim that a physical relation was actually created or removed. A persisted-to-ephemeral finding describes a materialization configuration transition, not data loss. All findings and diagnostics use `model_inferred` evidence.
