# Offline Helm API version change comparison

`compareHelmApiVersionChanges` is an internal, offline helper in
`packages/evidence/src/helm-api-version-changes.ts` (not re-exported from the
package entrypoint). It compares two caller-supplied normalized Helm render
snapshots (`base` and `head`) and reports resources whose API version changed
within the same API group.

## Identity and comparison rules

Each resource is keyed by `(group, kind, namespace, name)`:

- Core API versions without a slash (for example `v1` or `v1beta1`) map
  explicitly to `group: ""` with `isCore: true`.
- Grouped API versions with one slash (for example `apps/v1` or
  `networking.k8s.io/v1beta1`) split into `group` and `version` with
  `isCore: false`.
- An API group change (for example `extensions/v1beta1` to `networking.k8s.io/v1`,
  or `v1` to `core/v1`) produces different identity keys and is not reported as
  an in-group version change.
- Template coordinates (`templatePath`, `documentIndex`) are source metadata, not
  identity. Moving a resource across templates or document indexes without a
  version change produces no change; moving it with a version change preserves
  both `baseSource` and `headSource`.
- Equal resource names in distinct namespaces (or omitted vs explicit namespace)
  are compared independently.

## Diagnostics and bounds

- Snapshot envelopes must share the same `chart.name`, have valid identifiers
  and safe source paths, and contain at most `10000` resources per snapshot.
  Violations throw `invalid normalized input`.
- Mismatched `renderContext` values return no changes and a single
  `incomparable-render-context` diagnostic.
- If either snapshot has `completeness` of `incomplete` or `failed`, no changes
  are emitted and a `render-unavailable` diagnostic records each affected side
  and completeness status.
- Records with missing or malformed `apiVersion`, `kind`, `name`, or invalid
  explicit `namespace` are excluded from change matching and surfaced as
  `missing-identity` diagnostics with their source coordinates.
- Duplicate identity keys within the same snapshot are excluded from change
  matching and surfaced as `ambiguous-duplicate` diagnostics with sorted source
  coordinates.
- All changes and diagnostics are deterministically sorted and carry an
  `evidenceLevel` of `static_tool` under an `evidenceCeiling` of `static_tool`.

## Scope and limits

- This module operates solely on normalized in-memory inputs. It does not run
  Helm, verify provenance, query Kubernetes clusters, inspect deprecation
  policies, or produce deployment verdicts.
- Callers are responsible for ensuring snapshot provenance, choosing matching
  `renderContext` values that cover all relevant render inputs, and mapping
  results into higher-level workflows.
