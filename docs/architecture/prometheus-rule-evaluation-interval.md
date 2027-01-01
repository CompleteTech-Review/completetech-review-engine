# Prometheus rule evaluation interval comparison

`comparePrometheusRuleEvaluationInterval` compares explicit group evaluation
intervals on retained rules in two complete, caller-normalized inventories. Its
identity is ruleset, group, rule kind and name. It reports a change only when
the head interval is longer, and preserves sorted source locations from both
snapshots. Alert and recording rules in the same group are evaluated separately.

The accepted fixed duration syntax is `0`, or integer values in descending
Prometheus unit order using `y`, `w`, `d`, `h`, `m`, `s` and `ms`, without
spaces. Years are 365 days, weeks are seven days, and arithmetic uses `BigInt`
with a `Number.MAX_SAFE_INTEGER` millisecond ceiling. Equivalent durations
compare equal. Invalid or overflowing durations are rejected as invalid
normalized input.

An absent explicit interval is incomplete observation. This helper does not
supply or infer a global Prometheus evaluation interval. Conflicting duplicate
declarations for the same logical rule are unresolved as ambiguous; matching
declarations with agreeing intervals can be compared. Disappeared and newly
added rules are outside this retained-rule comparison. Inventories are capped at
10,000 declarations and results are deterministic under input reordering.

The evidence ceiling is `static_tool`. The helper consumes normalized input; it
does not parse rule files, run promtool, verify inventory completeness or
provenance, evaluate expressions, consider alert hold time, or claim a change in
actual notification delay.
