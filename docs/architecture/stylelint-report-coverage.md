# Offline Stylelint per-file report coverage

`mapStylelintReportCoverage` derives report completeness from a trusted
reviewed-file inventory and decoded per-file Stylelint outcomes, then passes
validated warning locations through `mapStylelintChangeEvidence`. It does not
invoke Stylelint, parse CSS, read repository configuration, or authenticate an
execution marker.

Every inventoried file is classified into one outcome:

- `linted` — the file was linted, including explicit empty (`warnings: []`)
  clean results.
- `parse_failure` — the file failed to parse; warnings must be empty.
- `skipped` — the file was skipped; warnings must be empty.
- `missing` — the file appeared in the trusted inventory but had no report
  entry.

Coverage is `complete` only when the inventory is marked complete and every
inventoried file has a `linted` outcome. Partial coverage—including incomplete
inventories, missing entries, skipped files, or mixed outcomes—is preserved as
`unknown` and projected as `incomplete` with no diagnostics so partial runs
cannot masquerade as clean complete results. When every inventoried file fails
to parse, the report status is `parse_failure`, coverage remains `unknown`, and
no diagnostics are emitted.

All paths in the inventory, changed-file list, report entries, and warning
locations must be unambiguous canonical repository-relative POSIX paths (no
leading `./`, traversal segments, absolute paths, backslashes, or duplicates).
Report entries outside the trusted inventory and warnings attributed to another
file are rejected with a fixed `invalid normalized input` error.

Only rule identifiers and validated line/column coordinates are forwarded to
`mapStylelintChangeEvidence`. Diagnostic prose (`message`, `text`, deprecation
or parse-error text) and repository configuration metadata are excluded from the
output. Flattened warnings are sorted deterministically before projection (including
span end coordinates), and per-file entries are sorted by canonical path, so
equivalent shuffled inputs yield identical output.

Inputs are bounded to 1,000 files and 1,000 total warnings. This internal
offline adapter does not alter package barrel exports, tool manifests, sandboxes,
or UI. Live Stylelint execution, report decoding from raw tool stdout, and
binding inventory/report/diff inputs to a single review snapshot remain outside
this change.
