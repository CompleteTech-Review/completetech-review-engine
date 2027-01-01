# SQLFluff split file admission

`mapSqlfluffSplitFileAdmission` combines already-decoded SQLFluff report batches
for one caller-declared revision. The caller supplies the reviewed `.sql` file
inventory and assigns every file to exactly one batch. Batch IDs must be unique,
and every batch must declare the same revision and use SQLFluff `3.4.2`. An
available batch must return exactly one report for each assigned file; duplicate,
missing, or out-of-assignment receipts are rejected. An unavailable batch must
have no reports and marks all of its assigned files unavailable. A successful
report with no violations remains a succeeded, clean file.

The helper accepts at most 5,000 reviewed or assigned files, 100 batches, 128
characters per batch ID and revision, and 20,000 total violations across the
combined input. Available reports are joined and passed once through
`mapSqlfluffJsonAdmission`, preserving the same normalization, changed-line
matching, deterministic ordering, and `static_tool` attribution as one complete
invocation. Per-file parsing and templating failures remain failed results.

This is an internal offline adapter. It does not invoke SQLFluff, authenticate
batch receipts, prove that the caller used the stated revision or pinned tool,
or run SQL or a database. The caller must establish that assignment, report,
revision, and changed-line index all refer to the same reviewed snapshot. The
version and revision fields are validated caller claims, and `static_tool` is an
evidence ceiling rather than proof of tool execution. No invocation or database
execution is included; live sandbox and CI integration remain unproven.
