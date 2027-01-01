# Combined Markdown lint coverage

`projectDocLintCoverage` is an internal offline composer for the existing Vale
and markdownlint projectors. The caller supplies one admitted Markdown path
inventory and one changed line range set. Tool reports outside that inventory
are listed in `mismatchedPaths` and do not enter document coverage.

Each changed admitted document reports the Vale status and markdownlint status,
whether both explicitly reviewed it, whether coverage is complete, and compact
finding identifiers and line coordinates. Vale and markdownlint versions remain
separate. Finding excerpts, diagnostic prose and fix suggestions are not
returned. Vale skipped or failed files and unavailable markdownlint inventories
produce partial coverage. A failed Vale execution does not discard validated
markdownlint findings, and a missing markdownlint report does not discard valid
Vale evidence.

An empty findings list establishes a clean result only when the corresponding
projector reports completed execution and complete coverage. The composer runs
no binaries, reads no repository files, and cannot authenticate execution or
bind the caller's inventory to a revision; those remain integration duties.
Package exports are unchanged.
