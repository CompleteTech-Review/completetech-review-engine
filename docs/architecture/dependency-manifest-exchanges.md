# Dependency manifest exchanges

`buildDependencyManifestExchanges` is an internal, offline helper in `@ctr/evidence`.
It passes the trusted binding and decoded changes to
[`normalizeDependencyReviewDelta`](dependency-review-delta.md). The envelope and every
change must match the trusted repository, base SHA and head SHA. The normalizer checks
relative manifest paths, field lengths and the 10,000-change limit before grouping.
It collapses exact repeats and rejects conflicting versions or sources for the same
ecosystem, package, manifest and action.

## Matching

For each exact combination of ecosystem, package name, version and source, the
entire normalized delta must contain one removal and one addition at distinct
paths. A second origin or destination rules out that identity, even if another
dependency moves in the opposite direction. Unrelated identities remain eligible.
All comparisons are case-sensitive and use the supplied versions literally.

An exchange requires at least one qualifying move in each direction between the
same two manifests. For example, if A loses two dependencies to B and gains one
from B, the result contains one pair with all three members. A cycle from A to B
to C and back to A produces no pair.

The smaller path in UTF-16 code unit order is `leftManifest`. Each member of
`leftToRight` was removed from that path and added to `rightManifest`.
`rightToLeft` records the reverse. Results are frozen and sorted by left then
right path, with members sorted by ecosystem, package name, version and source.

## Evidence limits

An incomplete delta returns `status: 'inconclusive'` and no exchanges because an
unseen change could invalidate a match. Validation still applies. A complete
delta with no matches returns `status: 'complete'` and an empty list. The caller
must authenticate the data and verify completeness and revisions.

This `static_tool` evidence describes changes in dependency membership. It cannot
establish a file rename, intent, compatibility or vulnerability status. The helper
does no I/O, makes no claim that a scanner or test ran, and has no effect on
blocking policy or public exports.
