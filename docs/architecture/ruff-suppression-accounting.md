# Ruff suppression accounting

`accountRuffSuppressions` compares a complete base snapshot with paired ordinary
and suppression-disabled head snapshots. The head reports must name the same
head, complete file roster, rule roster, Ruff version and execution configuration.
Trusted base-to-head file and line correspondence handles renames and shifts.

A base diagnostic is attributed to a file-level or inline suppression only when
it is missing from the ordinary head report, survives in the suppression-disabled
head report, and matches a source-derived suppression scope at its mapped head
location. If it is missing from both head reports, it is reported as fixed. An
unmapped diagnostic, missing scope, stale or partial report, or mismatched roster
does not become a suppression or a fix. Duplicate findings retain occurrence
multiplicity, and result ordering is deterministic.

This private evidence primitive consumes synthetic caller-provided evidence and
does not run Ruff or connect to runtime wiring. Results have a `static_tool`
evidence ceiling; source scopes and line mappings still depend on trusted caller
input.
