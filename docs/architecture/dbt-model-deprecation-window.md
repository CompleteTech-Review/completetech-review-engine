# dbt model deprecation window

`compareDbtModelDeprecationWindows` is an internal offline helper in
`@ctr/evidence` that compares two caller-decoded, normalized dbt project
snapshots (`before` and `after`) sharing a `project_id`. It surfaces declared
model versions whose `deprecation_date` moved earlier while at least one direct
downstream model in the `after` snapshot still explicitly depends on that
version.

## Identity and date model

- Model versions are identified strictly by `(package_name, name, version)`.
  Identical model names in different packages remain separate.
- Explicit dependencies are matched either by exact `unique_id` in
  `depends_on.nodes` or by exact `(package_name, name, version)` in
  `depends_on.refs`.
- Unversioned references (`version` omitted) are never implicitly resolved to
  `latest` or any versioned model. When a matching versioned model exists, an
  `unversioned-ref` diagnostic is emitted instead.
- Multiple distinct `unique_id` values sharing the same
  `(package_name, name, version)` tuple produce an `ambiguous-node` diagnostic
  and are excluded from findings.
- Calendar dates are strictly validated `YYYY-MM-DD` strings using Gregorian
  leap-year arithmetic (including `2024-02-29` valid and `2025-02-29` /
  `1900-02-29` invalid). Dates are compared lexicographically without calling
  `Date` or consulting the system clock.

## Input assumptions and bounds

- Each snapshot must declare `project_id`, `complete`, and `nodes`.
- At most 5,000 nodes and 20,000 total dependency edges are accepted per
  snapshot. Identifier length is bounded at 512 characters and version length at
  64 characters.
- Duplicate `unique_id` values within a snapshot, duplicate entries within a
  node's dependency lists, cross-project snapshots, malformed records, and
  invalid calendar dates are rejected by throwing an error.
- When either snapshot has `complete: false`, the helper emits an
  `incomplete-inventory` diagnostic and returns no findings.
- When a model node in `after` omits both `depends_on.nodes` and
  `depends_on.refs`, an `incomplete-dependencies` diagnostic is emitted. An
  explicitly empty dependency array means the node has no declared dependencies.
- Unresolved `depends_on.nodes` and versioned `depends_on.refs` entries emit
  `unresolved-node` and `unresolved-ref` diagnostics respectively.

## Evidence ceiling and limits

Every result and finding carries the `model_inferred` evidence level. Output
ordering is deterministic using locale-independent code-unit comparison. The
helper does not execute dbt, parse SQL or YAML manifests, resolve implicit
`latest` versions, traverse transitive dependants, or make claims about actual
runtime outages. Package exports, execution, UI and policy remain unchanged.
