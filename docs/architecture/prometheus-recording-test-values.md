# Prometheus recording test expected values

`comparePrometheusRecordingTestValues` compares caller-normalized before and
after snapshots of promtool recording-rule test cases. It reports a numeric
expectation only when the test case remains present and its expression is a
single metric reference, optionally with a simple label selector. Compound
PromQL expressions are inconclusive because this helper does not evaluate
PromQL or infer which recording rule caused an output.

A test case is paired by its stable caller-supplied ID, group, evaluation time,
and referenced metric. Within that pair, a series is identified by its full
expected label set, compared after sorting label keys. A missing label set is a
`series_removed` diagnostic; the same label set with a different finite numeric
sample is a `value_changed` diagnostic. Both kinds retain before source
locations, and value changes also retain the after location. Multiple series
and samples at different evaluation times remain independent. Signed finite
values compare as numbers.

Removed tests, compound expressions, and unsupported sample kinds are listed
as inconclusive with source attribution. An incomplete snapshot returns no
findings. Inputs are limited to 10,000 cases, 50,000 samples and 100 labels per
sample; text and relative paths are bounded and validated. Duplicate case IDs
and duplicate expected label sets within a case are rejected. Output is sorted
deterministically and capped at `static_tool` evidence.

The module consumes normalized inputs only. It does not parse promtool YAML or
output, run promtool or tests, evaluate PromQL, inspect alert assertions, or
prove that the caller's input is authentic or complete.
