# Offline browser operation flag conflicts

`checkBrowserOperationFlagConflicts` checks whether a compound UI operation has
a required conjunction whose individual features require incompatible values for
the same browser flag on the same exact `(browser, version)` target and table
revision.

## Semantics

Inputs reuse `BrowserTarget`, `FeatureUsage`, and `BrowserSupportSource` from
`browser-support-check`, plus explicit caller-supplied `flagRequirements` pairs
(`{ name, value }`) on each support entry.

- Conflicts are reported **only** within one conjunction, on one exact target,
  under one table revision. Requirements from separate browser versions,
  unrelated operations, or alternative conjunctions are never combined.
- Opaque caniuse `flags` strings are preserved for diagnostics only and are
  never parsed into assumed flag names or values. Omitting `flagRequirements`
  yields `missing-flag-requirements` rather than a fabricated conflict or
  agreement; callers must pass `flagRequirements: []` to assert no flag
  requirements.
- Missing targets, missing table/revision, revision mismatch, missing entries,
  conflicting duplicate entries, and non-`supported` statuses (`partial`,
  `unknown`, `unsupported`) are recorded in `missingEvidence` so callers can
  distinguish missing evidence from demonstrated incompatibility. When a
  conjunction has both a demonstrated flag conflict and partial/non-supported
  evidence, it reports `conflict` while retaining `missingEvidence`.
- At the operation level, an alternative conjunction with no conflicts and no
  missing evidence makes the operation `compatible` on that target; otherwise
  any `unknown` alternative keeps the operation `unknown`, and the operation is
  `conflict` only when every alternative conjunction has a demonstrated conflict.

## Bounds and scope

Limits match adjacent internal evidence modules: 1,000 operations, 1,000 total
conjunctions, 1,000 targets, 1,000 table entries, 10,000 requirement/target
pairs, 32 flag entries per table row, 128-character symbolic identifiers, and
512-character relative POSIX paths. Duplicate IDs, sparse arrays, and invalid
shapes throw `invalid normalized input`. Output provenance is capped at
`static_tool`.

This module is internal to `@ctr/evidence` and does not change public package
exports or register new tools.

## Limitations

- Consumes caller-normalized offline data only; it does not resolve
  Browserslist queries, fetch caniuse-lite data, or execute browsers.
- Does not verify authenticity or freshness of the table revision string.
- Does not parse opaque caniuse flag notes or model runtime feature detection.
- Live sandbox, tool-pack registration, and end-to-end PlatformScout runtime
  integration remain open.

## Rollback

Remove `packages/evidence/src/browser-operation-flag-conflicts.ts`,
`packages/evidence/test/browser-operation-flag-conflicts.test.ts`, and this
document. No public exports, tool registrations, schemas, or migrations depend
on this module.
