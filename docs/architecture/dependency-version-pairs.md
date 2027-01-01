# Dependency version pairs

`pairDependencyVersions` is a pure internal helper for SupplyShield that turns the separate `added` and `removed` rows from `normalizeDependencyReviewDelta` into explicit version observations within one verified repository, base commit and head commit.

Each row is keyed by exact `(ecosystem, packageName, manifest, source)`. When both `removed` and `added` rows exist for that key, the helper compares the version strings opaquely (`===`): different strings produce a `changed` observation with `fromVersion` and `toVersion`, and identical strings produce an `unchanged` observation. It does not parse semver or assume release ordering. Rows without an exact partner stay separate as `added` or `removed`, so manifest moves and source switches are never collapsed into a version change.

The helper validates the trusted binding, `deltaValidatorVersion`, record count limit, field formats, relative manifest paths and duplicate/conflict rules even when `complete` is `false`. Exact duplicates collapse; conflicting rows with the same `(ecosystem, packageName, manifest, action)` fail. When `complete` is `false`, the helper refuses to infer transitions and returns `status: 'incomplete'` with an empty observation list.

Returned observations are frozen, sorted deterministically, bound to the verified revision provenance and stripped of any extra properties so raw reports are never carried forward. This helper does not query registries, determine vulnerabilities or change evidence promotion.
