# Prometheus rule group evaluation intervals

`comparePrometheusRuleGroupIntervals` compares two complete, caller-normalized
Prometheus rule group snapshots to detect increases in effective evaluation
interval for retained alert and recording rules.

A group is identified by its relative `file` path and group `name`. Identical
group names in different files remain distinct identities. Within a group, rules
are identified by `kind` (`alert` or `recording`) and `name`.

## Effective interval resolution

- When a group sets `interval`, that explicit duration is used with
  `source: 'group'`.
- When a group omits `interval`, the caller-supplied `defaultInterval` on that
  snapshot is used with `source: 'default'`.
- No default interval is assumed. If any group omits `interval` and its snapshot
  omits `defaultInterval`, the helper returns `status: 'incomplete'` with sorted
  `missingDefaults` entries and no observations.

Durations follow Prometheus duration syntax (`y`, `w`, `d`, `h`, `m`, `s`, `ms`
in descending order, positive values only) and are compared in exact
milliseconds, so equivalent values such as `1m` and `60s` or `1m30s` and
`90000ms` produce no finding. Decreases in evaluation interval (faster cadence)
and groups with no retained rules are not flagged.

## Bounds and determinism

- Snapshots must have `status: 'complete'`; `omitted` or `parse_failed` inputs
  return `status: 'incomplete'` with `unavailable` populated and no
  observations.
- Duplicate `[file, name]` group identities within a snapshot, duplicate
  `[kind, name]` rule identities within a group, invalid durations, and unsafe
  paths are rejected with `invalid normalized input`.
- Input limits are 2,000 groups and 10,000 total rules per snapshot. Returned
  observations are sorted by `file` then `group` and bounded to 500 entries,
  with `truncated` and `totalIncreasedGroups` reporting overflow. Retained rule
  references inside each observation are sorted by `kind` then `name`.

## Evidence ceiling and non-goals

The evidence ceiling is `static_tool`. This helper consumes caller-normalized
data only: it does not run `promtool`, parse YAML or PromQL, prove snapshot
completeness, or estimate actual incident response latency.
