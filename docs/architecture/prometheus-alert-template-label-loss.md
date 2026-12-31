# Prometheus alert annotation label loss

`comparePrometheusAlertTemplateLabelLoss` compares two caller-normalized
inventories. It matches alerts by relative file, group and alert name, then
matches annotations by key. Each rule supplies an explicit `outputLabels` set
for the expression at template expansion time. The caller must keep configured
group and alert labels separate from that set.

For example, suppose an expression used to return `instance` and `job` and now
returns only `job`. If the same summary still contains both
`{{ $labels.instance }}` and `{{ $labels.job }}`, the helper reports one
`lost-template-label` for `summary` and `instance`. A configured `instance`
label cannot suppress the report. Repeating a reference or editing nearby text
does not change the result. Added, removed and renamed rules, keys or references
and labels already missing before the change produce no loss.

## Supported templates and uncertainty

Annotation values are decoded strings. The helper recognizes only simple
`{{ $labels.name }}` and `{{ $value }}` actions with optional spaces, tabs or
line breaks inside the delimiters. The sample value and literal text outside
actions, including bare `$labels.name`, contribute no label references.
Pipelines, trim markers, functions, control flow and malformed actions make the
whole retained annotation unsupported. Diagnostics identify the affected side.

Both inventories and both matched rule extractions must be complete. An
incomplete inventory prevents comparison. An incomplete rule or a label set
marked `incomplete` or `dynamic` prevents claims for that rule. Only
`{ status: 'complete', labels: [] }` represents a known empty output.
Uncertainty makes the result `inconclusive` while preserving independent losses.
Diagnostics follow file, group, alert, annotation and label order. Losses include
both source locations. Results and errors omit annotation text.

## Bounds and evidence

Each snapshot accepts up to 2,000 rules and 20,000 annotations. Each rule accepts
up to 256 output names. Label names and annotation keys match
`[A-Za-z_][A-Za-z0-9_]{0,255}`. Paths, group and alert names, and annotation
values allow up to 512, 1,024 and 4,096 characters respectively. Line and column
numbers must be positive safe integers. Invalid input, duplicate identities,
keys or output names, and more than 10,000 diagnostics cause a generic error.

This internal helper assumes inert input. The caller must verify snapshot scope,
completeness and tool execution independently. Only separately supplied trusted
provenance passing `assertProvenance` sets `evidenceLevel` to `static_tool`,
the ceiling for every tier. Invalid provenance raises `invalid_provenance`.
The helper does not parse YAML or PromQL, run promtool, render templates or
establish that a rule fires or a notification reaches an operator.
