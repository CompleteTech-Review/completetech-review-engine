# dbt source freshness cadence

`compareDbtSourceFreshnessCadence` connects caller-decoded effective dbt source
freshness thresholds (`warn_after` and `error_after`) to an explicitly supplied
bounded schedule of freshness checks. It identifies retained sources whose
warning interval used to contain at least one scheduled observation in `base`,
but now transitions directly from `healthy` at one scheduled observation to
`error` at the next in `head`.

## Caller contract

Each of `base` and `head` supplies:

- `sources`: caller-resolved `DbtSourceFreshnessManifest` source records.
- `schedules`: a map keyed by exact dbt source `unique_id`
  (`source.<package>.<source_name>.<table_name>`). Project names and partial
  prefixes are rejected; schedules are never inferred from project names.

Each schedule provides:

- `last_loaded_at_minutes`: explicit load origin instant in minutes. Missing or
  `null` values produce an `unavailable-schedule` diagnostic with reason
  `missing-load-origin`.
- `evaluation_offsets_minutes`: non-negative integer offsets (in minutes)
  relative to `last_loaded_at_minutes`. Offsets are deduplicated and sorted
  ascending to support irregular gaps deterministically.
- `skipped_offsets_minutes` (optional): offsets explicitly skipped within the
  bounded timeline and excluded from active observations.

Threshold durations reuse `dbt-source-freshness` units (`minute`, `hour`,
`day`) normalized to minutes. Classification follows dbt's strict greater-than
rule: an observation age is `error` when `age > error_after`, `warn` when
`age > warn_after`, and `healthy` otherwise.

## Findings and diagnostics

When a retained source has active thresholds and schedules on both sides, a
`warning-interval-skipped` finding is emitted if `base` had at least one `warn`
observation and `head` has no `warn` observation plus an adjacent
`healthy -> error` transition. The finding records:

- `cause`: `schedule-changed`, `thresholds-changed`, or
  `schedule-and-thresholds-changed`.
- Normalized `base_warn_minutes`, `base_error_minutes`, `head_warn_minutes`,
  and `head_error_minutes`.
- `base_warning_offsets_minutes` and `head_transition` (both offsets and
  absolute instants).

Unknown, unresolved, disabled, or incomplete freshness configurations and
missing/disabled schedules or missing load origins are preserved as structured
diagnostics (`unavailable-effective-freshness`, `inactive-freshness-check`,
`unavailable-schedule`). Added, removed, or renamed sources (changed
`unique_id`) are ignored after validation. Safe-integer overflows in threshold
durations or observation instants are rejected.

## Limits

All outputs are `model_inferred` for the supplied bounded timeline only. This
helper does not execute dbt, contact schedulers, query warehouses, parse SQL or
YAML, or imply that any live freshness check ran. Package exports, sandbox
integration, and UI are unchanged.
