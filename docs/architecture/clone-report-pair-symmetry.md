# Offline jscpd pair symmetry summary

`summarizeCloneReportPairSymmetry` accepts caller-normalized jscpd pair observations and changed-line records. It delegates validation, pair ordering, changed-line overlap selection, provenance, and the 2,000-pair bound to `correlateCloneBlocks`. Unordered pair identity includes both complete repository-relative paths and both inclusive ranges, so reversed endpoints collapse while distinct overlapping ranges remain separate.

The result reports the unique retained pair count and the summed raw observation multiplicity for those pairs. Per-file counts include each unique retained pair touching that file once, its raw multiplicity, and distinct changed-line coverage. Same-file pairs count once for pair participation and their changed lines are unioned through `summarizeCloneChangedLineCoverage`; files with no retained pair still appear with zero counts. Diagnostics contain paths and ranges only, never source snippets.

The helper is internal and offline. Evidence follows the supplied origin and is capped at `static_tool`; it does not execute jscpd, establish a repository root or revision, or attest that observations came from a live scan. Callers must normalize paths against their trusted root before invoking it.
