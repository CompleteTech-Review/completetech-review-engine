# Offline release target case portability check

`checkReleaseTargetCasePortability` composes `checkReleaseEntryPointTargets`
with an internal ReleaseGuard diagnostic that identifies missing concrete `head`
entry-point targets which would match a packed file under an ASCII
case-insensitive comparison.

## Contract

The caller supplies the same bounded `base` and `head` package entry-point
inventories required by `checkReleaseEntryPointTargets`. Validation, bounds
enforcement (at most 1,000 targets and 10,000 packed files per snapshot, exact
package name equality, safe ASCII relative paths, and duplicate rejection), and
normalization are delegated directly to `checkReleaseEntryPointTargets`.

For each `missing-target` diagnostic produced for `head`, the check normalizes
`head.packedFiles` by stripping an optional leading `./` prefix and groups them
by ASCII lowercase folding (`A`–`Z` to `a`–`z`). All diagnostics preserve
`packageName`, `subpath`, `condition`, `targetPath`, `isDeclaration`, and
`evidenceLevel: 'static_tool'`.

- Exact matches produce no diagnostic and retain their original status.
- Missing concrete targets without any ASCII case-folded packed candidate keep
  only their original `missing-target` diagnostic.
- Missing concrete targets with one ASCII case-folded candidate keep
  `missing-target` and add `target-case-mismatch` with `matchKind: 'single'` and
  that normalized candidate path.
- Missing concrete targets with multiple ASCII case-folded candidates keep
  `missing-target` and add `target-case-mismatch` with `matchKind: 'ambiguous'`
  and the deterministically sorted `candidatePaths`.
- `preexistingOmissions` from `checkReleaseEntryPointTargets` are preserved as
  returned and are not promoted or silently resolved.

## Comparison limits

- Matching folds **ASCII case only** (`A`–`Z` to `a`–`z`). Non-ASCII Unicode
  case folding, locale-specific rules, normalization forms (NFC/NFD), and
  filesystem-specific case tables are not modeled.
- Directory and file segments are compared as a whole normalized relative path;
  symlinks, hardlinks, and alternate mount casing are not modeled.
- Incomplete inventories (`inventoryComplete: false` on `base` or `head`) leave
  `status: 'inconclusive'` and suppress both `missing-target` and
  `target-case-mismatch` diagnostics. Compatibility is never declared from an
  incomplete inventory.
- Unresolved patterns (`unresolvedPattern: true` or `unresolvedPatterns: true`)
  keep `status: 'inconclusive'`. Wildcard expansion is never inferred.
- Missing targets are never silently resolved to a case-variant candidate.

## Offline limits

This module operates only on synthetic or pre-extracted bounded inventories. It
does not access a filesystem, unpack tarballs, inspect `package.json`, execute
package code, run tests, or modify shared package exports, agent manifests, or
CI ingestion. Trusted callers must authenticate inventories and bind them to the
intended package revisions. Owners remain responsible for live sandboxed tool
pinning, integration, and release policy.
