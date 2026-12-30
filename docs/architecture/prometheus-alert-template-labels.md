# Prometheus alert template label references

`comparePrometheusAlertTemplateLabels` is a package local comparison over
caller-normalized inventories. A rule identity is `(file, group, rule)`; an
annotation is retained by its name within that identity. Only annotations and
literal references present on both sides are eligible for a finding. Renaming
an annotation therefore starts a new comparison identity.

For each side, the caller supplies parsed literal `$labels.name` references,
their source locations, and complete effective label names from both the
expression and the alert rule. Effective names are their union: a label from
either source satisfies a reference. A finding is emitted only when a retained
annotation still contains a reference, that reference had an effective source
before, and neither source supplies it after. Repeated occurrences of a label
in one annotation are reported once, at the first sorted reference location.

Indirect lookups and incomplete rule, annotation, expression, rule-label, or
inventory analysis produce inconclusive diagnostics. The comparison validates
and bounds input (2,000 rules, 10,000 annotations, 20,000 references, and
20,000 source names) and caps output at 10,000 diagnostics. Ordering is stable
regardless of input order. Output contains rule keys, annotation and label
names, and locations; it never contains template bodies, PromQL, or series
values.

The evidence ceiling is `static_tool`. This helper trusts caller parsing and
normalization, does not evaluate PromQL or templates, and cannot prove runtime
label availability or whether a template renders successfully. Indirect
template operations cannot be resolved statically and remain inconclusive.
