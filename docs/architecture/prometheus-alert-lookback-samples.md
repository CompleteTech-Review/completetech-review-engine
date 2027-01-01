# Prometheus alert lookback sample feasibility

`analyzePrometheusAlertLookbackSamples` compares caller-normalized Prometheus
alert range selectors against normalized scrape schedule observations to flag
windows that can no longer contain the minimum number of samples required by a
caller-identified operation (for example `rate` requiring at least 2 samples).

This helper is internal to `@ctr/evidence` and is not re-exported from the
package entrypoint.

## Inputs and bounds

Each snapshot inventory is either `complete` (with bounded `scrapeSchedules` and
`rules`) or unavailable (`status: 'omitted'` or `status: 'parse_failed'`).

- **Bounds:** at most 10,000 scrape schedules, 10,000 rule declarations, and
  20,000 selectors per snapshot. `minSamples` must be a safe integer from `1` to
  `1,000,000`.
- **Identities and locations:** names match
  `/^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/` (at most 512 characters, no empty, `.`,
  or `..` segments). File paths are relative (1 to 1,024 characters, no leading
  `/` or drive prefix, no empty, `.`, or `..` segments) with positive safe
  integer line numbers. Duplicate `(ruleset, group, alert, file, line)` rule
  declarations or duplicate `selectorId` entries inside a rule are rejected.
- **Duration grammar:** matches `prometheus-rule-query-offset`: `0` or a
  non-empty descending sequence of `<digits>y`, `<digits>w`, `<digits>d`,
  `<digits>h`, `<digits>m`, `<digits>s`, and `<digits>ms` (at most 64
  characters), parsed with exact `BigInt` arithmetic and rejected above
  `Number.MAX_SAFE_INTEGER` milliseconds. Scrape intervals must be strictly
  positive.

## Exact sample counting and classification

For a selector with lookback duration `W`, evaluation offset `O`, scrape
interval `I > 0`, and scrape alignment phase `A`, samples are counted in the
left-open, right-closed interval `(O - W, O]`:

- `minPossibleSamples = floor(W / I)`
- `maxPossibleSamples = ceil(W / I)`
- When both `A` and `O` are fixed, the exact sample count for scrape times
  `A + k * I` is
  `floorDiv(O - A, I) - floorDiv(O - A - W, I)` using exact `BigInt` division.

Each selector in `head` is classified as:

- **Sufficient** (omitted from findings): `minPossibleSamples >= minSamples`,
  including exact boundaries such as `W = 60s`, `I = 30s`, `minSamples = 2`.
- **`impossible`:** `maxPossibleSamples < minSamples`. No alignment can ever
  provide enough samples (for example `W = 30s`, `I = 30s`, `minSamples = 2`).
- **`alignmentDependent`:** `minPossibleSamples < minSamples <= maxPossibleSamples`
  with known alignment and evaluation offset. Reports `meetsMinimum` and
  `exactSamples` for the observed alignment.
- **`unresolved` (inconclusive):** missing scrape schedule, unknown scrape
  interval, unknown lookback, unknown alignment or evaluation offset (when the
  window is alignment-dependent), ambiguous conflicting scrape schedules, or
  ambiguous conflicting rule declarations.

Findings record `trigger` (`scrape-interval-increased`, `lookback-shortened`,
`both`, or `unchanged`), previous and current window counts when available,
sorted source locations, `alertFired: 'not_evaluated'`, and
`policyDecision: 'not_evaluated'`. Unrelated jobs do not affect selectors
targeting other jobs, and multiple selectors in the same rule are evaluated
independently by `(ruleset, group, alert, selectorId)`.

If either inventory is `omitted` or `parse_failed`, the result is
`status: 'incomplete'` with `unavailable` listing the missing snapshots and
empty result arrays. Output order is deterministic and independent of input
order.

## Limits and evidence level

The evidence ceiling is `static_tool`. This helper operates strictly on
offline, caller-normalized observations: it does not parse YAML or arbitrary
PromQL, execute `promtool`, query Prometheus, infer missing samples, evaluate
policy acceptability, or claim that an alert fired.
