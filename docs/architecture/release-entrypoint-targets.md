# Offline release entry-point target check

`checkReleaseEntryPointTargets` complements `diffPublicExports` for ReleaseGuard
by checking whether declared published entry-point targets for `base` and `head`
are present in each snapshot's own complete packed-file inventory.

## Contract

The caller provides two single-package inventories (`base` and `head`) with the
same `packageName`, each containing:

- `inventoryComplete`: whether the packed-file list represents the complete
  shipped artifact inventory for that snapshot.
- `targets`: already resolved, bounded public subpaths, export conditions, and
  relative target paths (including declaration targets such as `.d.ts`, `.d.mts`,
  and `.d.cts`), with optional `unresolvedPattern: true` when a pattern could
  not be resolved.
- `packedFiles`: the packed relative file paths for that snapshot.
- `unresolvedPatterns`: optional snapshot-level flag when pattern resolution was
  incomplete across the package manifest.

Each target is joined against its own snapshot's packed-file set after stripping
an optional leading `./` prefix. Different export conditions (such as `import`,
`require`, and `types`) are checked independently per `(subpath, condition)` key.
A target that is renamed between `base` and `head` produces no diagnostic when
the new target ships in `head`. A `(subpath, condition)` missing from both
`base` and `head` is separated into `preexistingOmissions` rather than reported
as a newly missing target.

## Diagnostics and inconclusive results

All diagnostics carry `evidenceLevel: 'static_tool'` and the result includes
`validatorVersion`.

- `missing-target`: a resolved `head` target is absent from `head.packedFiles`
  and was not already missing for that `(subpath, condition)` in `base`.
  `isDeclaration` marks `.d.ts`, `.d.mts`, and `.d.cts` targets.
- `incomplete-inventory`: `inventoryComplete` is `false` on `base` or `head`.
  The result `status` is `inconclusive` and `missing-target` diagnostics are
  suppressed because completeness cannot be assumed.
- `unresolved-pattern`: `unresolvedPatterns` is `true` at the snapshot level or
  `unresolvedPattern` is `true` on a target. The result `status` is
  `inconclusive`. Resolved `head` targets are still checked when both
  inventories are complete and `base` has no unresolved pattern covering that
  `(subpath, condition)`.

## Validation and bounds

Each snapshot allows at most 1,000 unique `(subpath, condition)` targets and
10,000 unique normalized packed files. Package names, subpaths, conditions, and
relative paths use conservative bounded ASCII subsets. Duplicate targets,
duplicate packed files (including duplicates after stripping `./`), mismatched
package names, sparse arrays, traversal (`..`), absolute paths, backslashes,
URL schemes, query/hash fragments, control characters, empty segments, and
`null` targets without `unresolvedPattern: true` are rejected with a generic
`invalid normalized input` error that does not echo caller input. Extra input
fields are discarded and inputs are not mutated. Output ordering is deterministic.

## Offline limits

This component does not:

- read files from disk, unpack tarballs, or inspect `package.json` directly;
- resolve export patterns, conditional exports, or TypeScript declarations;
- load modules, execute tools, run tests, publish packages, or recommend versions;
- verify provenance, inventory completeness, or snapshot binding;
- wire itself into shared package exports, the sandbox runner, agent manifests,
  CI ingestion, or UI.

A trusted caller must authorize the operation, authenticate extraction and
packing, and bind both complete inventories to the intended package revisions.
Owners must decide sandboxed tool pinning, integration, and release policy.
Live tool execution (such as `oasdiff`, `buf breaking`, and package packing in
the Tier 0 sandbox) remains open.
