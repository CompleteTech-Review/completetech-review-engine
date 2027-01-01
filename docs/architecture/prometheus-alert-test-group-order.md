# Prometheus alert test group order

`comparePrometheusAlertTestGroupOrder` checks caller-normalized promtool test
inputs across two revisions (`before` and `after`) for a newly reversed
`group_eval_order` that places an alert rule consumer ahead of its recording
rule producer at a shared evaluation tick.

## Supported subset

- Both revisions provide normalized `rules` and `tests` inventories marked
  `status: 'complete'`. Any `incomplete`, `unavailable`, or `parse_failed`
  inventory produces an explicit `uncertain` result with
  `reason: 'incomplete_inventory'` and lists the affected revision slots in
  `unavailable`.
- Producer and consumer rules are matched by stable relative `file` path,
  `group` name, and rule name (`record` or `alert`), distinguishing duplicate
  group or rule names across different files.
- Only explicit dependencies with `timing: 'same_tick'` are evaluated.
  Dependencies marked `prior_tick` are ignored. Dependencies marked `unknown`
  are reported as `inconclusive` with `reason: 'unknown_dependency_timing'`.
- Both producer and consumer group positions must be present in each revision's
  `groupEvalOrder` array. Missing test IDs in `before`, missing rule
  identities, or missing order entries in either revision produce explicit
  `inconclusive` diagnostics rather than claiming a reversal or absence.
- A reversal is reported only when `beforeProducerIndex < beforeConsumerIndex`
  and `afterConsumerIndex < afterProducerIndex`. Unrelated insertions that
  preserve relative order are not reported, and each affected consumer is
  reported separately with `testId`, `producerGroup`, `consumerGroup`,
  `recordingRule`, `alert`, and the before/after indices.
- Diagnostics do not assert whether any alert fired or passed.

## Bounds and determinism

Inputs are bounded to 10,000 groups, 20,000 recording or alert rules, 10,000
tests, 10,000 `groupEvalOrder` entries per test, 20,000 dependencies per test,
and 1,024-character strings. Duplicate identities within the same inventory or
`groupEvalOrder` list and non-relative file paths throw an error. Output arrays
are deterministically sorted regardless of unordered input array ordering.

## Out of scope

This internal offline helper does not parse PromQL, infer evaluation cadence,
execute promtool or rule evaluations, or claim live alerting outcomes. The
evidence ceiling is `static_tool`.
