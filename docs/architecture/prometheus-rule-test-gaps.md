# Prometheus rule test selection gaps

`comparePrometheusRuleTestGaps` compares caller-decoded alert and recording rule
expectations with explicit, caller-resolved rule file inventories for retained
test suites. It matches a definition by rule kind, group and name, then checks
whether the definition's exact file is present in that suite's selected files.
When exactly one matching definition exists outside a complete suite inventory,
the result is `omitted`, including when that definition still exists in another
rule file. Updating the suite inventory to include the moved file reports
`selected`.

Multiple matching definitions are `ambiguous`; the projection does not choose a
file by name or group alone. A complete definition inventory with no matching
rule reports `missing_definition`. Missing expansion data reports `unavailable`.
Partial suite or definition inventories that cannot prove selection or omission
report `indeterminate`. Results retain suite, expectation, group, rule kind and
candidate file identity and use stable ordering.

Inputs are bounded to 1,000 suites, 10,000 definitions, 5,000 files per suite
and 20,000 expectations. Paths must be relative and traversal-free, and suite,
expectation and definition identities must be unique. The evidence ceiling is
`static_tool`.

This is static coverage only. It trusts the caller's decoded expectations,
definition inventory and resolved file lists. It does not read files or glob
the filesystem, run promtool, evaluate PromQL, establish inventory completeness
or authenticity, or claim that any test passed. The caller must provide enough
expansion data to support a complete comparison.
