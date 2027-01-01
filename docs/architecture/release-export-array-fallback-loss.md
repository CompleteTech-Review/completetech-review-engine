# Offline release export array fallback loss check

`compareReleaseExportArrayFallbackLoss` compares ordered package export
alternative arrays for `base` and `head` snapshots using the same
`(packageName, subpath, condition)` identities as
`checkReleaseEntryPointTargets`.

## Contract

The caller provides normalized `base` and `head` snapshots for the same
`packageName`, each containing:

- `inventoryComplete`: whether `packedFiles` is complete for that snapshot.
- `entries`: unique `(subpath, condition)` entries with ordered `alternatives`.
- `packedFiles`: relative packed file paths for that snapshot.
- `unresolvedEntries`: optional flag marking snapshot-level unresolved entries.

Each alternative supplies an explicit normalized `outcome`:

- `acceptable`: eligible target; requires a bounded normalized relative path.
  The first acceptable alternative is selected and evaluation stops.
- `invalid-target`: ineligible alternative skipped during fallback so a later
  acceptable alternative may be selected.
- `unsupported`: requires explicit `resolutionEvidence` (`resolved-acceptable`
  or `resolved-skipped`). Omitted or `unresolved` evidence marks the result
  `inconclusive` and stops selection for that entry.

Different conditions such as `import` and `require` are evaluated independently
per `(subpath, condition)` key.

## Diagnostics and inconclusive results

All diagnostics carry `evidenceLevel: 'static_tool'` and the result includes
`validatorVersion`. Ordering is deterministic by code, subpath, condition, side,
and alternative index.

- `selected-target-changed`: a retained public subpath's selected target path
  changed between `base` and `head` when both selected files are packed.
- `fallback-lost`: a retained public subpath had an acceptable target in `base`
  but lost all acceptable alternatives (or the condition entry) in `head`.
- `invalid-target-fallback`: an `invalid-target` alternative was skipped before
  selecting a later acceptable target.
- `missing-target`: the first acceptable target is absent from `packedFiles`.
  Unlike `invalid-target`, evaluation does not fall back past it; the result
  is `inconclusive` and `selected-target-changed` is withheld for that entry.
- `missing-resolution-evidence`: an `unsupported` alternative lacked explicit
  resolution evidence; the result is `inconclusive`.
- `incomplete-inventory` / `unresolved-entries`: snapshot completeness could
  not be assumed; the result is `inconclusive` and comparisons are suppressed.

Removed subpaths are not reported as `fallback-lost` or
`selected-target-changed`.

## Validation and bounds

Each snapshot allows at most 1,000 unique `(subpath, condition)` entries, 64
alternatives per entry, and 10,000 unique normalized packed files. Duplicate
entries, duplicate packed files (including duplicates after stripping `./`),
mismatched package names, sparse arrays, traversal (`..`), absolute paths,
control characters, `null` targets for acceptable outcomes, and unexpected
`resolutionEvidence` on non-`unsupported` outcomes are rejected with a generic
`invalid normalized input` error that does not echo caller input. Inputs are not
mutated.

## Offline limits

This component is internal to `@ctr/evidence`. It does not install packages,
read files from disk, parse `package.json`, resolve export patterns or nested
conditions, execute modules, or modify shared package exports. Callers must
supply accurate normalized observations and complete packed-file inventories.
Live sandboxed tool execution remains open.
