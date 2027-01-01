# Prometheus recording-rule freshness fit comparison

`comparePrometheusRecordingFreshnessFit` compares configured recording-rule
evaluation intervals against the explicit lookback windows of directly dependent
rule queries across two complete, caller-normalized inventories.

This helper is internal to `@ctr/evidence` and is not re-exported from the
package entrypoint.

## Supported inputs and bounds

Each inventory is either complete (`status: 'complete'`) or unavailable
(`status: 'omitted'` or `status: 'parse_failed'`).

- **Producer identity:** `(ruleset, group, series)`.
- **Consumer identity:** `(ruleset, group, rule, queryId)`.
- **Dependencies:** caller-resolved direct `(producer, consumer)` pairs. No
  PromQL parsing or dependency inference is performed.
- **Names:** bounded to 512 characters matching
  `/^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/` with no empty, `.` or `..` segments.
- **Locations:** relative `file` paths (1 to 1,024 characters, no leading `/`,
  no drive prefix, no empty, `.` or `..` segments) and positive safe integer
  `line` numbers.
- **Inventory bounds:** at most 10,000 producer declarations, 10,000 consumer
  declarations, and 10,000 direct dependencies per complete inventory.
- **Duplicate records:** duplicate producer `(ruleset, group, series, file, line)`,
  consumer `(ruleset, group, rule, queryId, file, line)`, or dependency
  `(producer, consumer)` entries in the same inventory throw
  `invalid normalized input`.
- **Duration grammar:** `0` or a non-empty descending sequence of `<digits>y`,
  `<digits>w`, `<digits>d`, `<digits>h`, `<digits>m`, `<digits>s`, and
  `<digits>ms` (at most 64 characters). Conversions use fixed factors
  (`1s = 1000ms`, `1m = 60s`, `1h = 60m`, `1d = 24h`, `1w = 7d`, `1y = 365d`)
  with `BigInt` arithmetic, rejecting values above `Number.MAX_SAFE_INTEGER`
  milliseconds.

## Comparison semantics

- Producer intervals are resolved from `interval` when fixed, or when `omitted`
  from `effectiveInterval` (if fixed) and then `globalDefaultInterval` (if
  fixed). Otherwise the producer interval is unknown.
- Consumer lookback windows require an explicit fixed `lookbackWindow`.
- **Introduced gaps (`introducedGaps`):** reported when the head producer
  interval is strictly longer than the consumer lookback window
  (`producerIntervalMs > consumerWindowMs`) and the dependency was previously
  `within_window`, `boundary_equal`, or absent (`new_dependency`). Each entry
  retains both source locations, exact original duration strings, millisecond
  values, `excessMs`, `previousStatus`, and `riskKind: 'static_configuration_risk'`.
  Pre-existing gaps are not re-reported.
- **Equality (`boundaryEqual`):** when `producerIntervalMs === consumerWindowMs`
  (including equivalent units such as `1m30s` and `90s`), the dependency is
  reported separately from gaps and unaffected rules.
- **Unaffected (`within_window`):** dependencies where
  `producerIntervalMs < consumerWindowMs` produce no finding.
- **Inconclusive (`inconclusive`):** missing or ambiguous producers/consumers,
  unknown producer intervals, unknown/omitted consumer lookback windows, or a
  head gap whose baseline comparison was inconclusive (`inconclusive-baseline`).
  All candidate source locations are retained.
- **Missing inventory:** if either `base` or `head` is `omitted` or
  `parse_failed`, the result is `status: 'incomplete'` with `unavailable`
  naming the missing sides and empty finding arrays.
- Output order is deterministic and independent of input order.

## Evidence limits

The evidence ceiling is `static_tool` and `findingNature` is
`static_configuration_risk`. This helper evaluates caller-normalized static
configuration only. It does not parse YAML or PromQL, invoke `promtool`, query
Prometheus, verify live scrape or rule-evaluation schedules, or claim that a
missed evaluation occurred at runtime.
