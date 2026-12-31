# Prometheus alert test timing

`comparePrometheusAlertTestTiming` compares caller-normalized alert identities,
before and after hold durations, and promtool firing expectations. A test is
reported as newly unreachable when its passing firing expectation was at or
after the first eligible evaluation with the previous hold and is before the
first eligible evaluation with the current hold.

Timing input is expressed in nonnegative integer milliseconds. Each eligible
case supplies the evaluation timestamp where the expression became continuously
true, the rule evaluation interval, and an expectation timestamp aligned to
that evaluation phase. The active interval starts at the supplied timestamp;
after a false evaluation or other reset, the caller must supply the first
evaluation of the new continuous true interval. The first firing evaluation is
computed as the start plus `ceil(hold / interval)` evaluation ticks. Equality
with the hold duration is eligible. A hold between ticks becomes eligible at
the next tick.

Cases may omit file or group when their normalizer did not retain that part of
identity. If that leaves more than one rule with the alert name, the result is
`inconclusive`. Missing timing, a negative elapsed interval, or an expectation
off the known evaluation phase is also inconclusive. Failed and no-alert
expectations do not establish a previously reachable firing expectation.
Results are sorted and input is bounded to 10,000 rules and 20,000 cases.

The helper does not parse Prometheus rule files or promtool output, evaluate
PromQL, infer expression truth, or validate the caller's timing assertions.
Callers must establish the continuous true interval and bind normalized rules
and cases to the same source revision. The evidence ceiling is `static_tool`;
this comparison does not establish live alert behavior.
