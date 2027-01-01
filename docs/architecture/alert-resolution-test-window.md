# Prometheus alert resolution test window

`compareAlertResolutionTestWindow` compares retained passing `no_alert`
expectations with the previous and current `keep_firing_for` durations using
caller-normalized facts. It reports a conflict only when an expectation was
eligible to resolve under the previous duration and falls before resolution
under the current duration. Failed cases and firing expectations are ignored.

A comparable case needs a prior firing evaluation, the first known inactive
evaluation, a rule evaluation interval, the expectation timestamp, an exact
file/group/alert identity, and every inactive evaluation from the first
inactive evaluation through the expectation. The sequence proves the supplied
inactivity history is uninterrupted and aligned to the cadence. Expectations
before the first inactive evaluation cannot conflict. Missing history, an
unknown phase, interrupted inactivity, or ambiguous alert names are listed as
inconclusive separately from confirmed conflicts.

The first resolution evaluation is the first evaluation at or after the first
inactive evaluation plus the hold duration. Integer tick rounding is used, and
equality at the expiry boundary is resolved. A zero duration resolves on the
first inactive evaluation. A conflict therefore occupies the half-open interval
from the previous resolution evaluation through (but excluding) the current
resolution evaluation. If durations are equal or the expectation is at the new
resolution evaluation, it is not reported as a newly inconsistent expectation.

The helper accepts at most 10,000 rules, 20,000 cases, and 20,000 inactive
evaluation timestamps per case. It does not parse rule files, execute promtool,
evaluate PromQL, or establish that a test actually fails. Callers must bind
normalized facts to the same source revision and supply accurate history. The
evidence ceiling is `static_tool`.
