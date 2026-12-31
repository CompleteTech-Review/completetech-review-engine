# Prometheus rule group `query_offset` comparison

`comparePrometheusRuleQueryOffsets` compares explicit `query_offset` settings
for retained Prometheus rule groups across two complete, caller-normalized
inventories. In Prometheus, `query_offset` controls the timestamp queried for a
rule group and is independent of the group's evaluation `interval`.

This helper is internal to `@ctr/evidence` and is not re-exported from the
package entrypoint.

## Supported inputs and duration grammar

Each inventory is either complete (`status: 'complete'` with bounded `groups`
and optional `globalDefaultOffset`) or unavailable (`status: 'omitted'` or
`status: 'parse_failed'`).

- **Group identity:** `(ruleset, group)` using bounded names (at most 512
  characters, matching `/^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/` with no empty,
  `.` or `..` path segments). Identical group names in different rulesets stay
  separate; renamed groups are treated as distinct identities and are not paired
  as shifts.
- **Locations:** relative `file` paths (1 to 1,024 characters, no leading `/`,
  no drive prefix, no empty, `.` or `..` segments) and positive safe integer
  `line` numbers. Duplicate `(ruleset, group, file, line)` entries in the same
  inventory are rejected.
- **Inventory bound:** at most 10,000 group declarations per complete inventory.
- **Duration grammar:** matches `alert-keep-firing-loss`: `0` or a non-empty
  descending sequence of `<digits>y`, `<digits>w`, `<digits>d`, `<digits>h`,
  `<digits>m`, `<digits>s`, and `<digits>ms` (at most 64 characters). Conversions
  use fixed factors (`1s = 1000ms`, `1m = 60s`, `1h = 60m`, `1d = 24h`,
  `1w = 7d`, `1y = 365d`) with `BigInt` arithmetic, rejecting values above
  `Number.MAX_SAFE_INTEGER` milliseconds.
- **Rejected inputs:** negative values, decimals, duplicate or out-of-order
  units, unknown units (`mo`, `us`, `ns`), whitespace, empty strings, and
  overflowing durations throw `invalid normalized input`.

## Comparison semantics and output

- Shifts are reported in either direction (`increased` or `decreased`) with
  `previousOffsetMs`, `currentOffsetMs`, `deltaMs` (`current - previous`),
  sorted `previousLocations` and `currentLocations`, and
  `policyDecision: 'not_evaluated'`.
- Equivalent composite durations (for example `1m30s` and `90s`, or `0` and
  `0ms`) normalize to the same millisecond count and produce no change.
- Optional `interval` observations are validated against the same duration
  grammar but ignored when comparing `query_offset`.
- Omitted `queryOffset` values resolve using the caller-supplied
  `effectiveQueryOffset` (per group) or `globalDefaultOffset` (per inventory)
  when fixed. When no fixed effective or global default is supplied, the group
  is reported in `unresolved` with `reason: 'omitted-with-unknown-default'`.
- Missing or `unknown` `queryOffset` observations are reported as
  `incomplete-observation` and take precedence over unknown defaults and
  multiple-declaration conflicts regardless of declaration order.
- Multiple declarations sharing the same `(ruleset, group)` identity are
  compared when their resolved offsets agree, and reported as
  `ambiguous-multiple-declarations` when they conflict.
- If either inventory is `omitted` or `parse_failed`, the result is
  `status: 'incomplete'` with `unavailable` naming the missing snapshots and
  empty `changes` and `unresolved` arrays.
- Output order is deterministic and independent of input order.

## Limits and evidence level

The evidence ceiling is `static_tool`. This helper returns deterministic
configuration observations from caller-normalized inputs only: it does not parse
YAML rule files, invoke `promtool`, query Prometheus, validate global defaults
against a live deployment, evaluate policy acceptability, or predict whether a
`query_offset` change will cause an alert outage.
