# Helm CronJob active window comparator

`compareHelmCronJobActiveWindow` is an internal, offline comparator that checks
two complete normalized Helm renders (`before` and `after`) for newly
introduced overlaps between a `batch/v1` `CronJob` resource's allowed active
time (`jobTemplate.spec.activeDeadlineSeconds`) and its next scheduled start
while `concurrencyPolicy` is `Forbid`.

## Supported subset

- Only `batch/v1` `CronJob` documents are assessed; other resource kinds are
  ignored after basic bounded validation.
- Identities are keyed by `(namespace, name)` with omitted namespace kept
  distinct from named namespaces, so two namespaces containing the same job name
  are evaluated independently.
- Fixed schedule intervals must be supplied independently per render via
  `fixedIntervals` as positive safe integers (`intervalSeconds`). When an
  interval entry includes `schedule`, it must match the CronJob's `schedule`
  string exactly.
- `concurrencyPolicy` accepts `'Allow'`, `'Forbid'`, or `'Replace'`. An
  omitted policy defaults to `'Allow'`.
- `activeDeadlineSeconds` must be an explicit positive safe integer.
- An overlap exists strictly when `concurrencyPolicy === 'Forbid'` and
  `activeDeadlineSeconds > intervalSeconds`. Equality (`===`) is within the
  interval and is not reported as an overlap.

## Diagnostics and inconclusive cases

- If either render is `incomplete` or `failed`, the result is `inconclusive`
  with `render-unavailable` diagnostics and no findings.
- Calendar schedules with no trusted fixed interval and CronJobs with an absent
  `activeDeadlineSeconds` are assessed as `unknown` with explicit diagnostics
  (`missing-fixed-interval`, `missing-active-deadline`).
- Duplicate CronJob identities and per-CronJob malformed fields are isolated to
  the affected CronJob so sibling CronJobs continue to be evaluated.
- If a CronJob's prior state was `unknown` and its `after` state overlaps, no
  newly introduced overlap finding is emitted; a `prior-state-unknown`
  diagnostic is recorded instead.
- All findings, assessments and diagnostics are sorted deterministically so
  reordering templates, documents or intervals does not change the output.

## Boundaries

- Does not parse cron expressions or infer actual job runtimes.
- Findings describe a possible skipped run only, never a guaranteed or observed
  skip.
- Evidence is capped at `static_tool`. Sandbox execution, policy changes and
  live cluster integration are out of scope.
