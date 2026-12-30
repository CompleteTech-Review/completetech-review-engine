# Prometheus alert group move comparison

`comparePrometheusAlertGroupMoves` compares complete, caller-normalized alert
inventories before and after a change. Each declaration includes a stable
ruleset and alert name, explicit labels, group, location, and the caller-resolved
effective evaluation interval in seconds with its source. It reports a move only
when the ruleset, alert name, and complete label set identify exactly one
candidate on each side, the group changes, and the current interval is greater
than the previous interval. Equal and faster intervals are not reported.

Each inventory is limited to 10,000 rules. Names, paths, label counts and values,
intervals, and source lengths are bounded and validated. Duplicate declarations
with the same ruleset, group, name, and labels are rejected. Multiple candidates
for the same cross-group association make that association ambiguous and it is
skipped. Missing effective interval or source data produces no cadence finding;
the caller must resolve group, rule, or default precedence before comparison.
An omitted or failed inventory returns `status: incomplete` and no moves. Input
ordering does not affect results.

The evidence ceiling and finding evidence level are `static_tool`. The helper
consumes normalized declarations; it does not parse Prometheus files, evaluate
PromQL, contact Prometheus, or prove inventory completeness, interval resolution,
or provenance. A slower configured cadence is not evidence of an outage or of
an alert firing. There is no public package export or live integration change.

Focused verification command:

```sh
pnpm --filter @ctr/evidence exec vitest run test/prometheus-alert-group-moves.test.ts --maxWorkers=1
```
