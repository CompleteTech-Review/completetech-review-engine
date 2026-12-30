# Prometheus alert loss comparison

`comparePrometheusAlertLoss` compares two complete, caller-normalized rule
inventories. A declaration is identified by logical ruleset, group, rule kind
and name. Recording rules remain separate from alert rules. An alert is reported
only when no declaration with that same logical identity remains in the head
inventory, including when several declarations existed in base. Moving a
declaration to another file or line within the same ruleset, group and alert
name therefore does not count as disappearance. Results retain the sorted base
file and line locations and omit expressions, annotations and label values.

Inputs must come from a complete inventory. An omitted snapshot or a failed
parse returns `status: incomplete`, identifies which snapshot was unavailable,
and reports no disappearances. A complete inventory may contain at most 10,000
declarations. Ruleset, group and rule names are safe identifiers of at most 512
characters; file names are relative paths of at most 1,024 characters; line
numbers are positive safe integers. Duplicate declarations at the same logical
identity and file location are rejected. Input ordering does not affect output.

The evidence ceiling is `static_tool`. This helper consumes normalized data; it
does not run promtool, parse source files, establish that the inventories are
complete or authentic, or ingest promtool errors. Its output describes static
rule-definition changes only. It does not establish that an alert fired, that
monitoring was unavailable, or that an operational outage occurred.
