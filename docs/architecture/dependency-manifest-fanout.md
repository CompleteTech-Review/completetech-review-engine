# Dependency manifest fanout

`buildDependencyManifestFanout` is an internal offline helper in `@ctr/evidence`.
It consumes caller-decoded dependency review observations through
`normalizeDependencyReviewDelta`, then groups exact ecosystem, package name, version,
action, and source values within the trusted repository/base/head binding. Each group
retains the distinct manifest paths that contributed an observation, sorted in
deterministic UTF-16 code unit order.

## Input assumptions and completeness

The caller must decode and verify the dependency review data and provide the trusted
repository and revisions. This helper does not parse a provider payload. The existing
normalizer validates the binding, fields, safe relative manifest paths, bounds, and
conflicting duplicate identities. Exact duplicate observations collapse before
fanout grouping.

`complete: true` yields `status: 'complete'`, including for a complete empty delta.
`complete: false` yields `status: 'inconclusive'`; available groups and their manifest
attribution remain visible, including when the incomplete delta is empty. A group is
only an exact observed tuple. Added and removed entries remain separate, and no move,
upgrade, or relationship between versions is inferred.

## Limits

The helper performs no I/O, does not fetch advisories, and does not infer vulnerability
status. It does not establish that caller-supplied decoded observations are
authoritative. It is not exported from the `@ctr/evidence` package entry point.
