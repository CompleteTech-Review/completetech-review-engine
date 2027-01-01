# Prometheus rule unit test expectations

`comparePrometheusRuleUnitExpectations` compares caller-decoded test references
with a caller-supplied alert-rule inventory. It does not read YAML or execute
promtool. A test reference is identified by suite file, test group, evaluation
time and named alert. Empty `expectedAlerts` arrays are retained, so negative
expectations remain visible as references. Rule file scope is taken from the
suite's `ruleFiles`; duplicate paths there are collapsed for matching.

With a complete inventory, a reference is stale when no in-scope alert has its
name. It is ambiguous when multiple in-scope rules share that name, since the
input does not provide enough information to choose one. Exactly one candidate
is reported as matched. Inventory entries marked as recording rules are
excluded from alert matching. An incomplete inventory produces `unverified`
references and no stale or ambiguity conclusions. An unavailable inventory is
represented by an unavailable result and requires an empty suite list.

Inputs are bounded to 10,000 rules, 2,000 suites, 10,000 groups, 20,000 tests,
5,000 rule-file paths per suite and 1,024 characters per string. Paths must be
relative and traversal-free. Suite paths, group names within a suite, rule
identities and reference identities must be unique. Results are sorted
deterministically and carry `evidenceCeiling: static_tool`.

This is configuration evidence only. It does not prove promtool was configured,
invoked or passed, and it does not establish test execution or monitoring
behavior. The caller is responsible for decoding, authenticating and binding
the inventory and suite observations to the same revision. Only the subset
represented by normalized alert rules, suite rule-file scopes, groups, named
alerts, evaluation times and expected alert names is supported.
