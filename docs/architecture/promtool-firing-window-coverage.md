# Promtool firing-window coverage

`assessPromtoolFiringWindowCoverage` joins `comparePrometheusAlertTestTiming` to
`joinPromtoolRuleTestEvidence` for one reviewed revision. For each changed alert
with apparently passing firing test cases, it partitions those case IDs into
`feasiblePassingFiring`, `unreachablePassingFiring`, and `unknownPassingFiring`,
and identifies changed alerts whose passing firing cases are all now too early
for the configured hold (`firingWindowStatus: 'all_too_early'`,
`allPassingFiringTooEarly: true`, and listed in
`alertsWithAllPassingFiringTooEarly`).

Original rule-file diagnostics and per-alert tool results remain visible
alongside the timing assessment. `ruleFiles` retains file diagnostics once per
rule file, and each alert row preserves `diagnosticFile`, `ruleFileChecked`,
`ruleFileStatus`, `passingFiring`, `passingNoAlert`, `failed`,
`labelMismatches`, `testStatus`, and the underlying `ruleTestJoinStatus` even
when timing evidence flags every passing firing case as too early, when the
owning rule file has diagnostics or failed to run, or when the timing snapshot
is unavailable or from another revision.

Timing evidence is attributed only when revision, rule file, group, alert, and
case identity (`id`, `file`, `group`, `alert`, `outcome: 'passed'`, and
`expectation: 'firing'`) all match. Alerts sharing an alert name across different
files or groups are assessed independently when full identity matches, and
remain `unknown` when underspecified or ambiguous. Missing timing rules, missing
cases, missing timestamps, negative elapsed intervals, and expectations off the
evaluation phase remain `unknown` and never produce an `all_too_early` claim. A
timing snapshot from a different revision sets the overall status to
`revision-mismatch` and leaves timing unavailable without erasing the original
rule/test join results.

## What this local report proves and does not prove

This report is a pure, deterministic offline join of caller-normalized inputs
bounded to 10,000 rules, 20,000 cases, and 1,000,000 rule/case comparisons per
join, with an evidence ceiling of `static_tool`. Given accurate caller-supplied
observations and hold timestamps bound to one revision, it proves which
apparently passing firing expectations are newly unreachable under
`comparePrometheusAlertTestTiming`'s exact tick-alignment rules and whether any
changed alert has lost its last feasible passing firing case.

It does not execute `promtool` or Prometheus, parse rule or test files, evaluate
PromQL, infer continuous expression truth, change timing policy, authenticate
revision provenance, verify inventory completeness, prove live alerting
behavior, or enforce automated merge/review gating.
