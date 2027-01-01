# Dependency version convergence

`analyzeDependencyVersionConvergence` is a pure static analyzer for SupplyShield that builds on `analyzeDependencyVersionCoexistence` and the normalized Dependency Review delta (`normalizeDependencyReviewDelta`). For each resolved version split, it explains whether the manifests actually converged onto one exact version, survived as a single manifest, were joined or replaced by newly participating manifests, or were completely removed.

It does not modify `analyzeDependencyVersionCoexistence` or its report shape.

## Input contract and reconciliation errors

Inputs are delegated directly to `analyzeDependencyVersionCoexistence(trusted, base, delta)`. All existing validation and reconciliation guarantees are preserved:

- Mismatched `repository`, `baseSha`, or `headSha` across trusted binding, base inventory, and normalized delta throw `DependencyVersionCoexistenceError`.
- Exact duplicate base coordinates and delta changes collapse idempotently.
- Conflicting duplicates (including the same `(ecosystem, packageName, manifest)` carrying multiple versions in base or conflicting delta actions) throw `DependencyVersionCoexistenceError`.
- Impossible removals and conflicting additions throw `DependencyVersionCoexistenceError`.
- If either `base.complete` or `delta.complete` is `false`, the analyzer returns `status: 'inconclusive'` with an empty `resolutions` array and `summary.headCoordinateCount: null`.

## Per-resolution attribution and outcomes

For each entry in `coexistence.resolvedSplits`, manifests are partitioned by exact path into three disjoint deterministically sorted lists while preserving exact `ecosystem`, `packageName`, `version`, and `source` attribution:

- `retainedManifests`: present in both base and head. Each entry records `manifest`, `baseVersion`, `baseSource`, `headVersion`, `headSource`, `versionChanged`, and `sourceChanged` (capturing source changes even when the version string is unchanged).
- `departedManifests`: present only in base. Each entry records `manifest`, `version`, and `source`.
- `addedManifests`: present only in head. Each entry records `manifest`, `version`, and `source`.

Each resolved split is assigned one mutually exclusive `outcome`:

- `converged_retained`: at least two retained manifests from base now share `headVersion` (even if other manifests departed or were added).
- `single_surviving`: exactly one manifest from base survived and no new manifest was added.
- `retained_with_new`: exactly one manifest from base survived and one or more new manifests were added at `headVersion`.
- `replaced_by_new`: no base manifest remained; only newly participating manifest(s) appear at `headVersion`.
- `removed_all`: no manifest carries the dependency in head (`headVersion` is `null`).

Output arrays and objects are frozen and deterministically sorted by `(ecosystem, packageName)` and then `manifest`, regardless of input ordering.

## Evidence boundaries

This module produces descriptive `static_tool` evidence only. It does not:

- Order versions or compare semantic version precedence.
- Infer semantic, ABI, or runtime compatibility between versions.
- Fetch packages, registries, advisories, or live GitHub endpoints.
- Verify that caller-supplied completeness flags are truthful.
- Establish that OSV-Scanner, Trivy, Syft, Dependency Review, or any runtime test executed.
