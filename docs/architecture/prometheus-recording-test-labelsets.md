# Prometheus recording test labelset comparison

`comparePrometheusRecordingTestLabelsets` compares caller-normalized expected
samples from promtool recording-rule tests. Each test case supplies an explicit
test identity, evaluation instant, recording rule, and expected samples. A sample
has a label map and finite numeric value. Inventories are complete or partial;
partial input produces an incomplete result with no loss claims.

Cases pair only when all three identity fields match. Label maps are normalized
by key order, so reordered maps and duplicate expectations do not change the
result. A loss is reported when a prior label set is absent after the change
while its numeric value remains among that same case and rule's outputs. This
distinguishes a missing series from another surviving series with the same
value. A value change on a still-present label set is not a labelset loss.
Renamed rules, different test identities, and different evaluation instants are
not paired. Findings expose the rule, case, evaluation instant, and label keys;
label values are omitted.

Inputs are bounded to 2,000 cases and 20,000 samples per inventory. Identity,
label keys, and label values are non-empty strings of at most 1,024 characters.
Malformed input and duplicate case identities are rejected.

The evidence ceiling is `static_tool`. This helper does not parse test files,
invoke promtool, evaluate PromQL, or establish that a runtime test failed or
passed. Its result depends on the caller's normalization and completeness
claims; it does not prove that expected samples correspond to actual runtime
outputs.
