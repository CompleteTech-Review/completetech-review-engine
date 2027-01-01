# Dependency manifest action inversions

`buildDependencyManifestActionInversions` is an internal offline helper in
`@ctr/evidence`. It uses `buildDependencyManifestFanout` to normalize a review,
then matches only exact ecosystem, package name, version, and source coordinates
that have both an added and removed observation. Each result has sorted unique
adding and removing manifest paths, plus the sorted paths present on both sides.
A path appearing on both sides is reported as shared; the helper does not pair
individual additions with removals or infer a rename.

## Input assumptions and completeness

The caller supplies already decoded observations and the trusted repository, base,
and head binding. The shared normalizer enforces its field and binding checks,
safe relative manifest paths, duplicate conflict rules, and input bounds (at most
10,000 observations, 1,024 characters per manifest path, 512 per package source,
256 per version, and 64 per ecosystem). Exact duplicate observations are
collapsed. Input order does not affect output order.

Complete input produces `status: 'complete'`. Incomplete input remains
`status: 'inconclusive'`; any exact inversions found in the available observations
are retained but must not be treated as a complete review. The report does not
query package registries or advisories and does not grade dependency risk.

## Limits

The helper does not parse or authenticate provider payloads and cannot establish
that caller-supplied observations are authoritative. It reports exact coordinates
only, so a version change or source change does not match. It is not exported from
the `@ctr/evidence` package entry point.
