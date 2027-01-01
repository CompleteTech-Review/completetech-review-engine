# Prometheus recording rule output conflicts

`comparePrometheusRuleOutputConflicts` compares caller-normalized observations of
recording rule outputs at one caller-selected evaluation instant. Each observation
supplies the namespace, metric, complete output labels, producing group, rule name,
file and line. The comparator reports a conflict only when at least two distinct
producer locations have the same namespace, metric and label values at the selected
instant. Label key order is canonicalized; label values remain exact and distinct.

Repeated identical records from one producer are retained as `repeatedRecords` on
that producer and do not create a conflict by themselves. Separate locations remain
separate producers, including when they belong to different groups. Namespaces are
caller supplied and are part of the comparison key, so outputs in separate
namespaces do not conflict.

The comparator does not parse rule files, evaluate PromQL, establish that a caller's
observations are truthful, infer labels from metric names, or establish runtime
impact. Inputs are bounded to 20,000 observations and 128 labels per observation;
names and paths have explicit length and syntax limits. A caller that cannot supply
complete output labels should pass `labels_unavailable`; omitted or failed
observations also produce an incomplete result. `evidenceCeiling: static_tool`
describes this offline comparison and does not claim that a tool or live system ran.
