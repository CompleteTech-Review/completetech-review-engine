# SQLFluff change evidence

`projectSqlfluffChangeEvidence` projects caller-decoded, per-file SQLFluff reports
onto an existing changed-line index. It accepts only SQLFluff `3.4.2` and a bounded,
reviewed list of unique repository-relative `.sql` paths. A report is required for
every listed file; each report says either `succeeded` (including an empty violation
list) or `failed` with a parsing or templating failure. Missing files cannot silently
look clean, and reports outside the reviewed inventory are rejected.

Violations require positive one-based line and position coordinates and a bounded
rule code. Exact duplicate `(line, position, rule)` records collapse, while distinct
rules at the same position remain separate. Results are ordered by path, line,
position and rule. Each diagnostic is matched against the caller's changed-line
index and carries `static_tool` evidence. Descriptions, SQL text, and suggested
replacement content are not copied into the result.

The module validates normalized records; it does not invoke SQLFluff, decode raw
output, expand templates, or execute SQL. The caller must authenticate the tool
execution and pin, establish the reviewed file inventory, decode failures correctly,
and bind reports and changed lines to the same authorized revision. The version
constant is an allowlist check on caller-claimed metadata, not proof that SQLFluff
ran. No database, migration-safety, or runtime claim follows from these diagnostics.

This helper is offline and not integrated with the DataGuard manifest, sandbox
runner, or CI ingestion. Those integrations and any live SQLFluff execution remain
open; no database or live CI test was performed.
