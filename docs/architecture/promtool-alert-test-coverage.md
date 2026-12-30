# Promtool alert test coverage projection

`comparePromtoolAlertTestCoverage` compares caller-normalized changed alert rules
with caller-decoded test observations. The rule inventory and observations must
refer to the same repository revision. A changed rule is attributable only when
the observation names its rule file, group and alert. Duplicate alert names in
other groups or files cannot establish coverage. The observed rule file list
must include the changed rule file; otherwise that rule is `unavailable`.

A passing firing expectation counts as positive coverage only when its expected
labels exactly match the changed rule labels. A passing explicit no-alert
expectation is reported separately as `negative_only`; it does not establish a
passing firing case. Failed cases and passing cases may coexist and are retained
separately. Label mismatches are listed but never count as coverage. When
mismatches are the only attributable observations, status is `label_mismatch`.
An alert with no attributable observation is `missing`. An unavailable
execution, revision mismatch or missing rule file is `unavailable`, not a
missing test.

Inputs are bounded to 10,000 changed rules, 5,000 rule files, 20,000 test cases
and 100 labels per alert. Paths must be relative and traversal-free. Case IDs
and changed rule identities must be unique. Results are deterministic and have
an evidence ceiling of `static_tool`.

This helper does not parse rule or test files, run promtool, validate caller
provenance, or establish that decoded observations are authentic or complete.
It does not run tests or establish live monitoring behavior. The caller must
bind normalized inputs to the same revision and provide decoded outcomes.
