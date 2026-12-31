# FrontendForge framework parse regressions

`findFrameworkParseRegressions` compares the fatal parse errors already exposed by
`projectFrameworkLintEvidence`. The caller supplies independent file completion
metadata for each pinned base and head run. A completed file with no fatal errors
is clean, including when the normalized report is empty. Skipped and not measured
files remain separate from parser failures; incomplete inventories cannot support
absence claims for files that were not listed.

Runs are comparable only when their caller supplied configuration identities and
normalized tool names and versions match. The result retains each report's origin
and reports configuration identities without replacing the projection's origin.
Parser errors are grouped by file, so multiple errors in a file produce one file
classification and a count. Locations are limited to twenty per file and contain
only line numbers; source snippets and diagnostic messages are omitted. Callers
may supply explicit base to head path correspondence for renames.

New, persistent and recovered classifications require comparable runs and known
completion on the relevant side. A new head failure against an incomplete base
inventory is indeterminate. A clean completed head file can recover a base failure.
Ordinary framework rule diagnostics are not included or compared. This module does
not invoke ESLint, change fork policy, authenticate the caller's pins, or establish
that a live execution occurred. The caller must bind each result and completion
inventory to its repository revision and execution record.
