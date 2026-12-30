# Offline Conftest resource evidence

`projectConftestResourceEvidence` projects caller-normalized Conftest policy outcomes
onto a supplied manifest inventory. An inventory file has a repository-relative path
and resources identified by zero-based document index, API version, kind, name and
optional namespace. This matches the identity convention used by
[`projectManifestValidation`](manifest-validation-evidence.md). The caller counts
documents consistently, including empty and non-resource documents, and binds the
inventory and report to the same reviewed snapshot. The helper does not parse YAML.

Each report entry carries one rule ID, its `fail`, `warn`, `pass` or `skip` outcome,
and the pinned Conftest and policy revisions. A revision mismatch is rejected.
Identical outcomes for the same resource and rule are deduplicated; conflicting
outcomes are marked `conflict` without selecting a winner. Results for identities
outside the inventory appear as `unmatched-resource` diagnostics and are never
attributed to an inventory item. Inventory resources without report entries have
status `missing`; skipped work remains `skip`. Rule IDs are retained individually,
and resources, rules and diagnostics have deterministic ordering.

The caller's `executionAttributed` assertion controls whether observed, non-conflict
rule outcomes carry `evidenceLevel: 'static_tool'`. Missing and conflicting outcomes
carry no evidence level. The helper does not authenticate execution, revisions,
snapshot binding or policy provenance. It returns only bounded paths and identifiers,
statuses and pinned revisions; arbitrary policy messages are discarded. Inputs are
bounded to 10,000 files, resources and report entries, with path and identifier
limits matching the manifest validation projection.

This is an internal offline projection. It does not interpret Rego, execute Conftest,
parse manifests, validate a cluster, change sandbox execution or prove that a tool
ran. Runtime owners must provide trusted policy/tool pinning, execution attribution,
normalization and integration. The existing InfraSentry manifest's Conftest listing
does not itself establish execution.
