# Dependency source split

`analyzeDependencySourceSplits` is an internal offline helper in `@ctr/evidence`.
It consumes caller-decoded dependency review observations through
`normalizeDependencyReviewDelta`, then groups observations by exact ecosystem,
package name, and version within the trusted repository/base/head binding. Each group
preserves source-to-manifest associations sorted in deterministic UTF-16 code unit
order.

## Findings

- **Addition split (`splits`)**: the same `(ecosystem, packageName, version)` has
  newly added references from at least two distinct sources across at least two
  different manifests. `hasRemoval` is `true` when the same change set also records
  a removal for that exact identity.
- **Source replacement (`replacements`)**: the same `(ecosystem, packageName, version)`
  has a single newly added source and at least one removal from a different source.
  Removals without additions produce no finding.

Output lists each distinct source once with its sorted manifests rather than
generating every source pair, keeping results deterministic and bounded by the
normalized change set size.

## Input assumptions and completeness

The caller must decode and verify the dependency review data and provide the trusted
repository and revisions. This helper does not parse provider payloads or contact any
registry. The existing normalizer validates the binding, fields, safe relative
manifest paths, bounds, and conflicting duplicate identities. Exact duplicate
observations collapse before grouping.

`complete: true` yields `completeness: 'complete'` and `status: 'complete'`.
`complete: false` yields `completeness: 'incomplete'` and `status: 'inconclusive'`,
while keeping observed splits and replacements visible.

## Limits

`scope` is always `'change-set-only'`. The helper reports only observations present
in the supplied change set: it does not claim a complete installed dependency graph,
does not access registries or advisories, and does not classify any source as safe or
unsafe. It is not exported from the `@ctr/evidence` package entry point.
