# Prometheus recording rule constant label changes

`comparePrometheusRecordingRuleLabelOverrides` compares caller-normalized
inventories for retained recording rules. Rule identity is the normalized
relative file, group and record name. Duplicate identities within either
inventory are rejected. Rule locations and explicit `labels` maps are compared
without returning label values.

Each rule also needs an independent expression label inventory. A complete
inventory lists every label the expression emits. When a constant rule label is
newly declared, it is reported as `overridden-expression-label` if the head
expression emits that key, or `added-constant-label` if it does not. A constant
value change is reported when the head expression emits the key. Removing a
constant that previously overrode an emitted expression label is reported as
`removed-constant-override`. Reordering label keys has no effect. Expression
inventories marked omitted or dynamic make the comparison inconclusive for
retained rules; omitted or failed rule inventories make it incomplete.

Inputs are bounded to 10,000 rules, 20,000 combined explicit and expression
label names per inventory, 256 labels per rule, 512-character identifiers,
1,024-character relative file paths, positive safe integer source lines,
256-character label keys, and 2,048-character label values. Results are capped
at 20,000 diagnostics. Duplicate expression label names and ambiguous rule
identities are invalid.

This internal helper consumes normalized data and does not parse PromQL or
Prometheus rule files. Its evidence ceiling is `static_tool`; it makes no claims
about time-series collisions, rule evaluation, runtime behavior, or the
completeness or authenticity of supplied inventories. Label values are used
only for comparison and never appear in diagnostics.
