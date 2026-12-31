# Offline Stylelint JSON admission

`admitStylelintJson` accepts an already-decoded Stylelint JSON formatter array and
projects its per-file source paths, rule identifiers, and one-based start and
optional end coordinates through `mapStylelintChangeEvidence`. The caller supplies
the execution version and status, reviewed inventory, changed ranges, and trusted
absolute checkout root. Absolute sources are admitted only beneath that root;
repository-relative sources are also accepted. Duplicate records and sources
outside the reviewed inventory reject the input.

Every inventory path needs a result before the report can be complete. Missing
results and ignored files yield `incomplete`; any non-empty parse error list yields
`parse_failure`. These statuses have no diagnostics. A result with an empty warning
list is clean when all inventory files are present. Warning ranges overlap changed
lines inclusively, and invalid rules or coordinates reject the report. Only rule
IDs and locations reach the evidence mapper. Warning text, source snippets, fixes,
and other Stylelint metadata are discarded. Evidence remains capped at Tier 0
`static_tool`.

This is an internal offline adapter. It does not invoke Stylelint, decode JSON text,
verify the claimed version or execution, inspect checkout files, or bind the
inventory and diff to an authorized review snapshot. The caller must provide those
trusted facts and ensure the decoded JSON reflects the actual tool output. No
runtime format or shared export is registered, and no live integration is present.
