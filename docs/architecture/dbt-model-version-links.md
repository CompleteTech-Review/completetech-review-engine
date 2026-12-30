# dbt model version links review

`reviewDbtModelVersionLinks` is an internal offline helper in `@ctr/evidence` that compares version-bound dbt model references across two caller-decoded synthetic manifests bound by an explicit revision correspondence (`project_id`, `target_id`, `base_revision`, and `head_revision`). It preserves package, model, version, and consumer identity and reuses the `DbtManifestNode` and `DbtManifestSource` conventions from `dbt-model-lineage`.

## Supported input subset

- Each manifest supplies `project_id`, `target_id`, `revision`, `nodes`, and optional `sources`. Both manifests must match the supplied `correspondence`.
- Each node supplies `unique_id`, `resource_type`, `package_name`, `name`, optional `version`, optional `latest_version`, optional resolved boolean `enabled`, optional `depends_on.nodes`, and optional `refs`.
- A `ref` with `version` set is pinned to that `(package_name, name, version)` tuple (defaulting `package_name` to the consumer's own package when omitted). A `ref` without `version` is unpinned and resolves against the `(package_name, name)` group's `latest_version`. Model names are never joined across packages.
- An explicitly empty `depends_on.nodes` array means the node's dependency list is complete; omitting `depends_on` or `depends_on.nodes` is reported as `incomplete-input`.
- References matching declared `sources` entries are recognized as valid source links and are not flagged as `unresolved-node`.
- Inputs are bounded at 5,000 combined node and source records and 20,000 combined `depends_on.nodes` and `refs` edges per manifest. Duplicate `unique_id` values, overlapping node and source IDs, duplicate `(package_name, name, version)` tuples, malformed IDs, and mismatched revision correspondence are rejected.

## Observations and deterministic diagnostics

- `pinned-version-removed`: a consumer in `head` pins a `(package_name, name, version)` that existed in `base` and is absent in `head`.
- `pinned-version-disabled`: a consumer in `head` pins a version that exists in `head` with `enabled: false`.
- `latest-version-changed`: an unpinned consumer in `head` references a model group whose unambiguous resolved latest version or node ID changed between `base` and `head`. When the old version is retained, pinned consumers of that version are not flagged.
- Diagnostics are deduplicated and sorted deterministically by code-unit order:
  - `disabled-node`: distinguishes an explicitly disabled node (`enabled: false`) from a missing reference when that evidence is supplied.
  - `unresolved-node`: a referenced node or version is absent from both `nodes` and `sources`.
  - `ambiguous-latest-version`: a model group has conflicting `latest_version` values, a `latest_version` pointing to a missing version, or multiple versions without a declared `latest_version`. When ambiguous on either side, `latest-version-changed` observations are suppressed for that group.
  - `incomplete-input`: a non-disabled node omits `depends_on` or `depends_on.nodes`.

## Evidence limits

Every observation and the top-level result are labeled `model_inferred`. The helper works offline on caller-supplied synthetic records; it does not run dbt, parse SQL, read warehouse data, verify runtime execution, or make governance decisions.
