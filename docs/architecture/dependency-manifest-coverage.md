# Dependency manifest coverage projection

`projectDependencyManifestCoverage` adds an internal coverage view around
`normalizeDependencyReviewDelta`. The caller supplies an expected manifest
inventory separately from the decoded change report, plus one completion
observation per manifest. Each observation is bound to the trusted repository,
base commit and head commit. Missing observations are reported as `missing`,
explicit incomplete observations as `partial`, and completed observations as
`complete`, including when no dependency changes were reported.

The inventory is the caller's expected comparison scope. It must include
manifests whose removal is in scope; the projection does not discover or infer
that inventory from reported changes. Manifest paths must be unique. Every
change must belong to an inventoried manifest with a matching ecosystem and an
observation for the same revision scope. Conflicting scopes, stale observations,
duplicate paths and changes for unobserved manifests are rejected.

The projection preserves normalized dependency changes as counts grouped by
ecosystem and action, and provides a per-manifest normalized change count.
Repeated identical change rows are deduplicated by the underlying normalizer
before counts are computed. Overall coverage is complete only when the
comparison envelope is complete and every expected manifest has a complete
observation. Output ordering is stable regardless of inventory, observation or
change input order.

The caller must authenticate the repository and revisions, independently build
and verify the expected manifest inventory, verify each report's repository,
base and head association, and substantiate every per-manifest completion
observation. This code does not interpret versions, correlate advisories, fetch
dependency data, decode provider payloads or establish that a scan ran.
