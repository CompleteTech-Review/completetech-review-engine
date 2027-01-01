# SignalWatch Prometheus alert annotation comparison

`comparePrometheusAlertAnnotations` compares caller-normalized base and head
inventories. Each inventory must be complete before comparison; omitted or
parse-failed input returns an incomplete result with no observations. It does
not parse Prometheus files or establish that the supplied inventory came from a
particular revision.

An alert is eligible only when its ruleset, group and alert name identify one
rule on each side, and its source file is unchanged. This avoids attributing
losses across ambiguous declarations, renamed alerts or moved files. Annotation
keys are unique within each rule and bounded along with rule and value sizes.
Observations are sorted deterministically and identify the source rule and key,
but never include annotation values. A previously populated key that is absent
or blank is a loss; changed populated text is reported separately as an edit.

This is structural review evidence. It does not prescribe mandatory annotation
keys, run promtool, validate alert expressions, or assert that an alert is
loaded, delivered or firing. Labels, hold durations, expressions and removed
alerts remain the responsibility of their existing checks.

The tests use synthetic normalized inventories and do not verify a parser,
Prometheus runtime behavior or alert delivery.
