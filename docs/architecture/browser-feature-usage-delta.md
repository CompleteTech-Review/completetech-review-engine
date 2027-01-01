# Offline browser feature usage delta

`compareBrowserFeatureUsageDelta` compares caller-normalized feature usage at
explicitly paired source sites (`before` and `after`) against a fixed browser
target roster and one pinned support table. It reuses `checkBrowserSupport` for
per-target status and emits `static_tool` evidence without running Browserslist,
fetching compatibility data, or inferring runtime browser behavior.

## Supported input subset

- Each entry in `sites` carries a unique symbolic `siteId` plus `before` and
  `after` `FeatureUsage | null` values (at least one must be non-null).
- Explicit site correspondence handles moves and renamed files: reusing the same
  `siteId` across changed paths or lines sets `moved: true` and keeps unchanged
  incompatibilities from being reported as new regressions.
- Repeated uses of the same feature across distinct `siteId` values are retained
  independently.
- `targets` is a caller-resolved list of `{ browser, version }` strings compared
  verbatim and case-sensitively.
- `beforeTable` supplies the pinned support table. When `afterTable` is omitted,
  `beforeTable` is used for both sides.
- Inputs are bounded to 1,000 sites, 1,000 targets, 1,000 table entries, and
  10,000 site/target pairs. Sparse arrays, duplicate `siteId` values, sites with
  both sides `null`, and invalid identifiers or paths throw
  `invalid normalized input`. Extra input fields are not copied into output.

## Classification and determinism

Diagnostics are sorted deterministically by `(siteId, browser, version)`, and
`affectedTargets` is deduplicated and sorted by `(browser, version)`:

- `regressed` (`affected: true`): a paired site switched from `supported` or
  `partial` to `unsupported`, or from `supported` to `partial`.
- `introduced` (`affected: true`): a newly added site (`before: null`) uses an
  `unsupported`, `partial`, or flagged-supported feature.
- `unchanged` (`affected: false`): the site retained the same support status or
  remained unsupported/partial across a rename or feature change.
- `improved` (`affected: false`): a paired site moved from `unsupported` to
  `partial`/`supported`, or from `partial` to `supported`.
- `removed` (`affected: false`): `after` is `null` (`reason: 'site-removed'`).
- `unknown` (`affected: false`): missing targets, missing table, missing table
  revision, missing entry, conflicting table entries, `table-unknown`, or
  `missing-before-status`. Missing data is never conflated with unsupported.
- `attribution-blocked` (`affected: false`, `reason: 'table-changed'`): the
  `beforeTable` and `afterTable` differ in revision or canonicalized entries.
  `attributionAllowed` is `false` and no targets are marked affected.

## Evidence limits and scope

This helper is internal to `@ctr/evidence` and is not exported from the package
entry point. Provenance carries `evidenceLevel: 'static_tool'` and validator
versions, and never implies runtime testing or browser execution. Callers remain
responsible for extracting complete feature inventories, supplying trustworthy
site correspondence, resolving Browserslist targets, and authenticating the
support table revision and entries. Sandbox integration, pinned tool/data
packaging, UI presentation, and end-to-end validation remain open for runtime
owners. All test fixtures are synthetic.
