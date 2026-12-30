# Dependency source drift

`detectDependencySourceDrift` is a pure internal helper that surfaces source attribution changes a version-only comparison can miss. It is not part of the package's public export surface.

## Behavior

The helper first calls `normalizeDependencyReviewDelta` with the caller's trusted repository, base commit and head commit binding. That step rejects stale heads, mixed repository or revision bindings, unsafe manifest paths, oversized inputs, and conflicting duplicate rows with the same `(ecosystem, packageName, manifest, action)` identity, and collapses exact duplicates.

Normalized changes are then paired by exact `(ecosystem, packageName, manifest)`. When a pair has both a `removed` row and an `added` row for the exact same `version` with different `source` strings, the helper emits a drift entry preserving the comparison `binding`, `ecosystem`, `packageName`, `manifest`, `version`, `previousSource` (from `removed`) and `nextSource` (from `added`). Results are sorted deterministically and frozen.

- Simultaneous version changes (`removed.version !== added.version`) are not reported as source drift.
- Entries in different manifests (including moved files) or different ecosystems are never paired together.
- Identical versions across multiple manifests are evaluated independently per manifest.
- `complete` is forwarded unchanged so callers can distinguish partial input (`complete: false`) from a complete comparison (`complete: true`).

## Limits

Source strings are treated strictly as opaque attribution labels with exact string equality. The helper runs completely offline, caps evidence at `static_tool`, and does not infer registry ownership, vulnerability status, package equivalence, or completeness beyond what the caller supplies. It does not invoke scanners, call GitHub, or imply that tests or CI checks ran.
