# Cargo feature edge activation

`compareCargoFeatureEdgeActivation` (`packages/evidence/src/cargo-feature-edge-activation.ts`)
compares two caller-supplied, already decoded Cargo metadata feature profiles
(`baseline` and `activated`) for the same workspace revision to explain packages
that become reachable from a supplied `rootPackageId` only under the activated
feature configuration. It is an internal offline helper; runtime wiring and
public exports remain unchanged.

## Conventions and graph rules

- **Workspace graph and feature edge reuse**: Each profile's metadata is
  validated through `projectCargoWorkspaceGraph` and follows the
  `cargo-feature-edges.ts` conventions for `dep_kinds` (`normal` default when
  `null` or omitted, plus `dev` and `build`), per-edge `target` strings,
  optional dependency resolution (explicit `dep.optional` or declared optional
  entries matched by hyphen-normalized `rename ?? name`, `kind`, and `target`),
  and trusted `tool` provenance.
- **Package ID preservation**: Reachability sets, edge keys, shortest-path
  steps, and sorted output entries preserve exact Cargo `packageId` values and
  never collapse packages by crate name or `(name, version)` pairs. Two crates
  with the same name and even the same version remain distinct whenever their
  package IDs differ.
- **Matched targets and dependency kinds**: Both profiles must declare the same
  `selection.target` triple and the same normalized `selection.dependencyKinds`
  set (default `['normal']`). Mismatches return `status: 'inconclusive'` with
  `evidenceLevel: null` and empty `newlyReachable`. Only edges whose `kind` is
  in the matched set participate in reachability, and an edge in `activated`
  matches `baseline` only when `(fromPackageId, toPackageId, kind, target)` are
  all equal.
- **Deterministic shortest path and first newly active edge**: Reachability is
  computed with cycle-safe breadth-first search from `rootPackageId`. Outgoing
  edges are sorted deterministically by `toPackageId`, unchanged-before-newly-active
  status on parallel hops, `kind`, `target`, and `dependencyName`. Every newly
  reachable package includes its deterministic shortest path and marks the first
  edge along that path that was absent from `baseline`
  (`firstNewlyActiveEdgeIndex`, `firstNewlyActiveEdge`, and
  `isFirstNewlyActive: true`). Packages already reachable in `baseline` (for
  example via an unchanged diamond route) are excluded.
- **Separate profile completeness**: Completeness is reported independently for
  `profiles.baseline` and `profiles.activated` (`resolve_absent`,
  `missing_member_node`, `unresolved_package_ref`, `missing_dep_kinds`,
  `missing_dependency_node`, `unknown_root_package`, `missing_root_node`).
  Incomplete profiles return `status: 'inconclusive'` and `evidenceLevel: null`
  without masking diagnostics on the other profile.
- **Conservative flag attribution**: `featureDiff.changedFlags` records every
  added feature, removed feature, `noDefaultFeatures` toggle, and `allFeatures`
  toggle. When more than one flag changed, `attributionStatus` is
  `'ambiguous_multiple_flags'` and `attributedFlag` is `null`; the helper never
  attributes causation to an individual flag when several changed.

## Input and output bounds

- **Inputs**: Up to 1,000 packages, 1,000 workspace members, 1,000 resolve
  nodes, 1,000 declared dependencies per package, 10,000 expanded resolved
  edges per profile, 32 `dep_kinds` entries per dependency, 256 features per
  selection or node, and 16 entries in `selection.dependencyKinds`. Non-empty,
  control-character-free strings are bounded to 1,024 chars (package IDs), 512
  chars (names/aliases), 256 chars (targets), and 128 chars (versions/features).
  Sparse arrays, duplicate IDs, invalid enums, and out-of-range options throw an
  error without mutating inputs.
- **Outputs**: `newlyReachable` is bounded by `maxNewlyReachable` (default 200,
  max 1,000) and each path is bounded by `maxPathEdges` (default 32, max 256).
  When truncation occurs, `truncated` is `true`, `totalNewlyReachableCount`
  reports the full count, `pathLength` and `pathTruncated` report the full path
  length, and `firstNewlyActiveEdge` plus `firstNewlyActiveEdgeIndex` remain
  populated even when that edge lies beyond `maxPathEdges`.

## Evidence limits

- **Evidence ceiling**: Always `'static_tool'`. `evidenceLevel` is
  `'static_tool'` only when both observations are complete, trusted `tool`
  snapshots for a matching target, dependency kind set, and workspace revision;
  otherwise `evidenceLevel` is `null`.
- **No tool execution**: This helper operates strictly on caller-supplied
  decoded metadata. It never invokes `cargo metadata`, runs Cargo's feature
  unification or build/test commands, evaluates `cfg(...)` expressions, contacts
  crate registries, or reads the filesystem.
- **Attribution scope**: Comparing two resolved profiles cannot prove internal
  Cargo feature-unification causation when multiple flags changed. Even when a
  single CLI flag changed (including `--all-features`, which enables all
  workspace features together, or a named feature that transitively activates
  other features), the output only correlates the observed graph delta with
  that profile-level flag difference.
- **Revision consistency**: Same-revision verification checks matching
  `workspace_members` sets and consistent `(name, version)` for shared package
  IDs, but callers remain responsible for ensuring both profiles were generated
  from the same source revision and lockfile.

## Verification

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/cargo-feature-edge-activation.test.ts --maxWorkers=1
```
