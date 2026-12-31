# Dependency version coexistence

`analyzeDependencyVersionCoexistence` is a pure static analyzer for SupplyShield that reconciles a caller-supplied base inventory of dependency coordinates with a normalized Dependency Review delta (`normalizeDependencyReviewDelta`). It distinguishes newly coexisting exact versions across manifests (for example, one manifest lagging behind an upgrade) from coordinated upgrades, resolved splits, and pre-existing unchanged splits.

## Input contract and limits

All three inputs—the trusted binding, the base inventory envelope, and the normalized delta envelope—must share the exact same `repository`, `baseSha`, and `headSha` (40 lowercase hexadecimal characters).

Field and collection bounds:

- Base inventory coordinates: at most `10,000` records.
- Delta changes: at most `10,000` records.
- `repository`: non-empty trimmed `owner/repo` string, at most `256` characters.
- `ecosystem`: non-empty trimmed token (`[A-Za-z][A-Za-z0-9._+-]*`), at most `64` characters.
- `packageName`: non-empty trimmed token allowing a leading `@` for scoped packages (`@?[A-Za-z0-9][A-Za-z0-9._+:@/-]*`), at most `512` characters.
- `manifest`: relative POSIX path, at most `1,024` characters, with no leading `/`, no backslashes, and no empty, `.`, or `..` segments.
- `version`: non-empty trimmed token (`[A-Za-z0-9][A-Za-z0-9._+:@/-]*`), at most `256` characters.
- `source`: non-empty trimmed token (`[A-Za-z0-9][A-Za-z0-9._+:@/-]*`), at most `512` characters.

Duplicate handling and reconciliation errors (`DependencyVersionCoexistenceError`):

- Exact duplicate base coordinates `(ecosystem, packageName, manifest, version, source)` collapse idempotently. Conflicting duplicates sharing `(ecosystem, packageName, manifest)` with a different version or source are rejected as ambiguous.
- Exact duplicate delta changes collapse; conflicting duplicates sharing `(ecosystem, packageName, manifest, action)` are rejected as ambiguous.
- Removals that do not match an existing coordinate and exact version in the base inventory are rejected as impossible removals.
- Additions for a `(ecosystem, packageName, manifest)` slot that already exists in the base inventory without a matching removal are rejected as impossible additions.

## Completeness and classification

Both `base.complete` and `delta.complete` are carried explicitly. If either is `false`, the analyzer returns `status: 'inconclusive'` with empty split lists and `summary.headCoordinateCount: null`, without attempting reconciliation that could emit misleading removal errors against a partial inventory.

When both inputs are complete, coordinates are grouped by `(ecosystem, packageName)` (keeping equal names in different ecosystems distinct and preserving scoped names). Versions are compared as exact strings without semver coercion or compatibility inference:

- `newSplits`: single exact version in base, multiple distinct exact versions in head.
- `resolvedSplits`: multiple distinct exact versions in base, single exact version in head.
- `unchangedSplits`: multiple distinct exact versions in both base and head (reported separately with exact base and head occurrences).
- Single-version packages (including coordinated upgrades where all manifests move from one version to another) are not reported as splits.

Every occurrence in `baseOccurrences` and `headOccurrences` retains its `version`, `manifest`, and `source` attribution. Output arrays are deterministically sorted and frozen regardless of input order.

## Evidence boundaries

This module produces descriptive `static_tool` evidence only. It does not:

- Infer semantic, ABI, or runtime compatibility between versions.
- Fetch packages, registries, advisories, or live GitHub data.
- Verify that the caller's base inventory or delta completeness flags are truthful.
- Establish that OSV-Scanner, Trivy, Syft, Dependency Review, or any runtime test executed.

The caller remains responsible for authenticating the repository, verifying the decoded evidence and completeness flags, and supplying trusted base and head revisions.
