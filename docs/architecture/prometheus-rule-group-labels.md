# Prometheus rule group label comparison

`comparePrometheusRuleGroupLabels` is an internal, offline comparator for bounded,
caller-decoded rule inventories using the `prometheus-3.0` profile, where group
labels are supported. It compares retained alerts by `(file, group, alert)`.
Effective labels are the group's explicit labels overridden by labels declared
on that alert. Added or removed alerts are outside the comparison.

Removed and changed effective labels are reported with their declaration origin
(`group` or `rule`) and source location. Label values are used only for
comparison and never copied into diagnostics. Moving an unchanged effective
value between group and rule scope produces no diagnostic. Duplicate group or
alert identities, incomplete extraction, unsupported profiles, and dynamic
templated effective values make the result inconclusive. Inputs and strings are
bounded and diagnostics have deterministic ordering.

This helper consumes decoded data only. It does not parse YAML, evaluate
templates or PromQL, run `promtool`, establish inventory provenance, or make
claims about runtime alert behavior or delivery. Its evidence ceiling is
`static_tool`.
