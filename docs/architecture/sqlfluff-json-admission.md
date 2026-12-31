# Offline SQLFluff JSON admission

`mapSqlfluffJsonAdmission` maps a deliberately small, already-decoded SQLFluff
JSON fixture shape into `projectSqlfluffChangeEvidence`: each entry has a
`filepath` and `violations`, and each violation supplies `code`, `start_line_no`
and `start_line_pos`. Coordinates are SQLFluff's one-based start coordinates.
The adapter requires SQLFluff version `3.4.2`, the independent reviewed `.sql`
file list, and the existing changed-line index. Every reviewed file must have
exactly one result; omitted and duplicate files are rejected.

`PRS` and `TMP` codes indicate parsing and templating failures respectively.
Such files are marked failed, so they cannot appear clean. A file containing
both failure codes is rejected as ambiguous. Other codes become static tool
diagnostics matched to the changed-line index. Input is capped at 5,000 files
and 20,000 violations before normalized violation records are collected.
Descriptions, SQL, and suggested fixes are never copied to output.

This is an offline mapping helper. It does not parse raw JSON, run or
authenticate SQLFluff, execute SQL, select dialects, compare migrations, or
define a public ingestion format. The caller remains responsible for trusted
execution provenance and binding the files and changed lines to the same
authorized revision. The pinned version is an allowlist check on caller-claimed
metadata, not evidence that the tool ran. Live sandbox and CI integration are
not established by the fixture tests.
