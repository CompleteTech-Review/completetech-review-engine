# Prometheus alert label override comparison

`comparePrometheusAlertLabelOverrides` accepts caller-normalized group label
and alert label declarations from two inventories plus an explicit list of
routing keys. For each retained alert (same file, group and alert name), it
computes each key's effective value and winning declaration: an alert label
wins over the same group label, and the group label is inherited when the
alert has no override. Added and removed alerts are outside this comparison.

A changed group declaration whose effective value remains unchanged under an
alert override is reported as `shadowed-group-change`. An effective value
change, including removing an override and revealing a changed group value, is
reported as `routing-change`. Equal effective values do not count as routing
changes even when the declaration level changes. Results include only routing
keys and source references (file, group, alert when applicable, line and
column); arbitrary label values are never copied to output.

Inputs are bounded to 2,000 groups and alerts per inventory, 20,000 label
declarations, 100 distinct routing keys and 1,024 characters per label value.
Files and source locations are validated, duplicate group or alert identities
and duplicate labels are rejected, and at most 10,000 changes are emitted with
`truncated` set if necessary. Incomplete inventories or declarations and
unresolved winning templates make the result inconclusive. Ordering of input
declarations does not affect output.

This is an internal offline comparison over normalized declarations. It does
not parse Prometheus files, resolve templates, evaluate PromQL, run `promtool`,
or simulate Alertmanager routing, grouping, or delivery. The result does not
establish that an alert fires or reaches a receiver.
