# Dependency manifest exclusive delta

SupplyShield's private `buildDependencyManifestExclusiveDelta(trusted, input, left, right)`
extends [`buildDependencyManifestIntersection`](dependency-manifest-intersection.md)
with the per-side exclusive change lists for a pair of distinct manifest paths. It
performs no I/O, runs completely offline, and is not exported from the `@ctr/evidence`
package entry point.

## Contract

The helper delegates binding validation, record normalization, path checks, exact-tuple
matching, and completeness handling to `buildDependencyManifestIntersection` (which in
turn delegates to [manifest fanout](dependency-manifest-fanout.md) and
[`normalizeDependencyReviewDelta`](dependency-review-delta.md)).

Each side reports its `manifest` path, `observedCount`, `observedOnly`, and `exclusive`
tuples matched by exact `(ecosystem, packageName, version, action, source)` strings:

- **Complete reviews** (`status: 'complete'`, `completeness: 'complete'`,
  `absenceProven: true`): `left.exclusive` and `right.exclusive` match
  `left.observedOnly` and `right.observedOnly`. Together with `shared`, each exclusive
  list reconstructs that manifest's normalized change inventory exactly.
- **Incomplete reviews** (`status: 'inconclusive'`, `completeness: 'incomplete'`,
  `absenceProven: false`): `observedOnly` lists the one-sided tuples that were observed,
  while `exclusive` is `null` on both sides so missing pages are never reported as
  proven absence.

All returned objects, arrays, and tuple entries are frozen. Swapping `left` and `right`
exchanges the two sides while keeping `shared` and the completeness outcome stable. Any
third manifest in the same review never leaks into `left`/`right` attribution, though
its binding and schema validity still govern the whole review.

## Limitations

- Evidence level is fixed at `static_tool`; the helper does not run scanners, tests, CI,
  or network requests.
- Exact matching does not infer package moves, upgrades, installed state, or risk.
- The underlying `normalizeDependencyReviewDelta` enforces unique `(ecosystem,
packageName, manifest, action)` keys per manifest; multiple versions or sources for
  the same package and action in the same manifest are rejected as invalid input.
- Only caller-verified, already-decoded review data is accepted. Live GitHub Dependency
  Review API pagination and Tier 0 sandbox execution remain outside this helper.

## Rollback

This change adds one private module, its focused unit test, this note, and a changeset.
It does not alter any existing exports, persisted schema, or runtime wiring. To roll
back, remove those four files in a revert commit; no data migration or configuration
change is required.
