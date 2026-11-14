# Workflow schema

Workflow definitions are tenant-scoped so a customer-approved DAG never crosses a tenant
boundary. Platform presets are copied into a tenant when enabled.

- `workflow_templates` holds the stable identity (`slug`, `name`, description). Templates
  may be renamed or re-described.
- `workflow_versions` pins a positive integer version, a JSON object document and a
  64-character lowercase hex content hash. Versions are unique per template and version
  number.
- `workflow_stages` holds the ordered nodes of one version: a stage key, a node type, an
  ordinal, and an object configuration. Stage keys and ordinals are unique per version.

Versions and stages are immutable **from insert**, which is stronger than the
"immutable once a run starts" requirement: there is no editing window at all. Create the
version and all its stages in one transaction; after commit, neither can be updated,
deleted or truncated.

## Node types

The database accepts these fourteen node types from the initial storage contract:

`trigger`, `routing`, `shared_scanner`, `specialist_agent`, `model_turn`,
`context_transform`, `parallel_branch`, `consensus`, `arbitrator`, `budget`, `human`,
`publisher`, `re_review`, `finish`.

Unknown node types fail the stage check constraint. The database guarantees an object,
a version pin and a content hash, not document or graph validity. The opt-in
[workflow document contract](workflow-document.md) provides strict application-layer
validation; it is not yet wired into storage writes or workflow execution. Its source
and limits are recorded separately because the original §14 specification is unavailable.
