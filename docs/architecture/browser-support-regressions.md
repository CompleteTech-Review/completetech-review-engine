# Offline browser support regressions

`findBrowserSupportRegressions` compares caller-normalized `before` and `after`
feature usage snapshots using `checkBrowserSupport` with the same resolved browser
target list and pinned support table. It neither executes Browserslist nor downloads
compatibility databases, and it leaves sandbox execution unchanged.

Each usage carries a caller-assigned stable identifier (`id`) that must be unique
within its snapshot. Duplicate IDs within `before` or within `after` are rejected
with `invalid normalized input`, as are missing or non-boolean `complete` flags,
sparse arrays, invalid identifiers and malformed inputs passed to
`checkBrowserSupport`. Extra fields are not copied into output entries.

Occurrences are matched across `before` and `after` by the exact tuple
`(id, feature, browser, version)`. Version strings are compared verbatim without
numeric coercion. Moving a usage to another line preserves its match and keeps it
classified as `unchanged` while reporting the head (`after`) source coordinates.
Reusing the same ID for a different feature does not match and is classified as
newly introduced.

Diagnostics are partitioned without dropping uncertain results:

- `unsupported` results go to `unchangedIncompatibilities` when matched,
  `newIncompatibilities` when unmatched and `before.complete` is `true`, or
  `indeterminateIncompatibilities` when unmatched and `before.complete` is `false`.
- `partial` results (including `supported` entries carrying flags, which
  `checkBrowserSupport` surfaces as `partial` with reason `support-flags`) remain
  visible in `partial` with their flags and `change` classification.
- `unknown` results (missing targets, missing table, missing table revision,
  missing entry, conflicting table entries, or `table-unknown`) remain visible in
  `unknown` with their reason and `change` classification.

Absence claims require explicit completeness: `absenceClaimAllowed` is `true` only
when both `before.complete` and `after.complete` are `true`, targets are non-empty,
the support table includes a revision, and `unknown` is empty. Provenance preserves
the `static_tool` evidence level along with both validator versions and the table
revision.

This module is internal to `@ctr/evidence` and is not exported from the package
entry point. Callers remain responsible for extracting complete feature inventories,
binding sources to trusted revisions, resolving targets and supplying an
authenticated support table. Sandbox integration, pinned tool/data packaging, UI
presentation and live CI validation remain open for runtime owners.
