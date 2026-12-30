# Velero namespace coverage

`reviewVeleroNamespaceCoverage` compares caller supplied required namespaces with
caller-normalized Velero schedule declarations. A requirement is scoped to an
exact cluster ID and revision. Schedule coordinates include the cluster, revision,
Velero namespace, and schedule name, so equal names in different scopes never
cover or conflict with each other.

## Selection and uncertainty

- In `include` mode, an explicitly listed included namespace is selected. An
  explicitly listed excluded namespace is excluded. A namespace listed in both
  sets is contradictory and remains unknown.
- In `exclude` mode, an explicitly listed included namespace is selected and an
  explicitly listed excluded namespace is excluded. An unlisted namespace stays
  unknown; the helper does not infer product defaults or assume the selector's
  complement.
- `unsupported` selection modes and incomplete extraction remain unknown for
  requirements they may affect. The helper does not interpret label selectors,
  wildcard behavior, or other unnormalized selector syntax.
- Repeated observations with the same schedule coordinates are accepted only
  when selection mode, extraction completeness, and both normalized namespace
  sets agree. Conflicting declarations do not select a winner and report the
  schedule coordinates and conflict reasons.
- A confirmed selected schedule establishes `selected` even if another schedule
  is unknown or excludes the same requirement. Without confirmed selection,
  uncertainty takes precedence over a definite exclusion. Requirements with no
  matching declaration remain `unknown`.

Inputs are bounded to 1,000 requirements, 1,000 schedules, 1,000 included and
excluded namespaces per schedule, and 10,000 total namespace references.
Identifiers are ASCII strings up to 128 characters. Duplicate requirements,
sparse arrays, malformed records, and oversized inputs throw the fixed
`invalid normalized input` error. Namespace sets are deduplicated and sorted;
results are deterministic and inputs are not mutated.

Every report and assessment uses `model_inferred`. This helper compares only
caller-normalized declarations. It does not parse manifests, authenticate input
provenance, access a cluster or storage location, infer caller objectives, or
establish that backups executed, succeeded, or restored. Input completeness and
cluster/revision identity must be established by the caller.

The module remains internal to `@ctr/evidence`; package exports, manifests, and
UI are unchanged. Tool-pack normalization, authenticated integration, and any
runtime backup or restore evidence remain outside this slice.
