# Helm job deadline drift

`compareHelmJobDeadlineDrift` is an internal offline helper that compares
caller-decoded `activeDeadlineSeconds` observations for retained batch `Job`
and `CronJob` job templates against two `helm-render-inventory` projections.

## Supported input

- `before` and `after` complete `helm-render-inventory` projections for the
  same chart name and matching `renderContext` values.
- `beforeObservations` and `afterObservations` containing up to 10,000 entries
  each, matched strictly by exact inventory identity (`apiVersion`, `kind`,
  `name`, and `namespace`).
- `activeDeadlineSeconds` set to a non-negative safe integer or `null` (when
  explicitly unbounded).
- Optional `podActiveDeadlineSeconds` set to a non-negative safe integer or
  `null`. It is validated independently and never merged with or compared
  against the Job-level deadline.

## Output categories

Findings are ordered deterministically by exact resource identity, so reordered
templates and reordered observations yield the same output. Every reported item
carries both `beforeSource` and `afterSource` references and
`evidenceLevel: 'static_tool'`.

- `shortened`: retained resources whose effective `activeDeadlineSeconds`
  decreased (`active-deadline-shortened`).
- `gainedLimits`: explicitly unbounded resources (`null`) that gained a numeric
  limit (`deadline-limit-added`).
- `removedLimits`: resources that changed from a numeric limit to `null`
  (`deadline-limit-removed`).
- `unassessed`: retained resources missing an observation in the current render
  (`render-data-unavailable`) or the prior render
  (`prior-render-data-unavailable`).
- `diagnostics`: `incomparable-render-context` when render contexts differ, or
  `render-unavailable` when either render is not complete.

Equal durations, lengthened deadlines, and unrelated CronJob edits such as
schedule changes produce no finding. Duplicate resource identities, duplicate
observations, invalid deadline values, unmatched observations, and inputs
exceeding 10,000 resources or observations throw `invalid normalized input`.

## Limitations

This helper operates solely on caller-decoded static render data. It does not
execute Helm, parse YAML, contact a cluster, evaluate pod-level deadlines
against job-level deadlines, or make any assertion about the runtime success or
failure of actual jobs. The evidence ceiling is `static_tool`.
