# Comparing dependency changes in two manifests

SupplyShield's private `buildDependencyManifestIntersection(trusted, input, left, right)`
compares two distinct, case-sensitive manifest paths in one decoded dependency review.
The caller verifies the evidence, supplies the trusted repository and revisions, and
determines whether the entire review is complete.

## Validation and matching

[Manifest fanout](dependency-manifest-fanout.md) calls
[`normalizeDependencyReviewDelta`](dependency-review-delta.md) before selecting either
manifest. The envelope and every record must match the trusted repository and both
40-character lowercase hexadecimal commit IDs. Even an unrelated record can invalidate
the review. The limit of 10,000 records applies before selection and deduplication.
Maximum lengths are 256 for the repository, 64 for the ecosystem, 512 each for package
name and source, 256 for version and 1,024 for each manifest path. Both selectors must
be nonempty, trimmed relative paths without backslashes or empty, `.` or `..` segments,
even when neither has any changes.

Exact duplicates count once. Conflicting versions or sources for the same ecosystem,
package, manifest and action invalidate the review. Across manifests a match requires
equal ecosystem, package name (including scope), version, action and source strings.
For example, if both manifests remove version `1` of the same package but add different
versions, only the removal is shared, assuming equal ecosystems and sources.

## Reading the result

Each side retains its requested path and count of distinct observed changes. Zero
means no change was observed for that path. The review cannot establish whether a
file exists or was deleted.

- Complete reviews partition observations into `shared`, `leftOnly` and `rightOnly`.
  Exclusivity applies only to this pair. A complete empty review yields three empty lists.
- Incomplete reviews are `inconclusive`. Observed matches remain in `shared`. Other
  observations keep their path in `unmatched` because the other side may be missing
  evidence. Both exclusive lists are `null`, even for an empty review.

Frozen lists preserve fanout's UTF-16 ordering by ecosystem, package, version, action
and source. Each observation retains only the contributing selected paths in sorted
order. Swapping selectors exchanges the sides and their exclusive lists while keeping
shared and unmatched observations stable.

This offline projection is limited to `static_tool` evidence. It makes no upgrade,
vulnerability or provenance judgment. It performs no I/O and establishes no scanner,
test or CI execution.
