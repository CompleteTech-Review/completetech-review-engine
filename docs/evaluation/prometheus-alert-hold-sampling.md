# Prometheus alert hold sampling comparison

`comparePrometheusAlertHoldSampling` and `calculateEarliestAlertEvaluation` in
`packages/evidence/src/prometheus-alert-hold-sampling.ts` provide an internal offline
calculation comparing when a continuously true Prometheus alert can first become eligible
to fire after changing group evaluation `interval` and/or alert `for` hold duration.

## Calculation model

Given a strictly positive group evaluation interval $I > 0$ and a non-negative alert hold
duration $H \ge 0$ (both parsed into exact `BigInt` milliseconds from Prometheus duration
syntax):

- When $H = 0$ (explicit `0`/`0s`/`0ms` or omitted `for`), the alert requires `0` additional
  intervals after the first true sample (`earliestFireOffsetMs = 0`).
- When $H > 0$, the earliest eligible evaluation relative to the first true sample occurs at
  $k = \lceil H / I \rceil = \lfloor (H + I - 1) / I \rfloor$ intervals after the first true
  sample, giving `earliestFireOffsetMs = k * I`.
- A retained alert is surfaced in `delayed` whenever `current.earliestFireOffsetMs >
previous.earliestFireOffsetMs`, including cases where the declared `for` duration
  decreased (`declaredHoldDecreased: true`) while a slower group cadence pushed the
  earliest eligible tick later.
- Cases where a faster cadence offsets a longer `for` duration (yielding an earlier or
  unchanged effective offset), zero-hold alerts across cadence changes, and changes that
  remain within the same evaluation tick are counted in `summary` without emitting delay
  findings.

## Identity, unknown inputs, and bounds

- Retained alerts are matched by `(ruleset, group, alert)` across complete `base` and
  `head` inventories. Both rule and group source locations (`{ file, line }`) are preserved
  on delayed and unresolved entries.
- Omitted `for` durations normalize to `0 ms` (Prometheus has no global `for` default).
  Omitted group `interval` settings resolve via `effectiveInterval` or inventory-level
  `globalEvaluationInterval` when supplied; otherwise they are reported as unresolved
  (`missing-group-interval`) rather than assuming a server default.
- Explicitly `unknown` or absent `interval` or `forDuration` fields are distinguished from
  `omitted` values and reported in `unresolved` (`unknown-group-interval`,
  `unknown-for-duration`). Missing group declarations report `missing-group-interval`.
- Duplicate logical alert or group identities across distinct locations are reported in
  `unresolved` (`duplicate-alert-identity`, `duplicate-group-identity`) with sorted bounded
  locations. Exact duplicate declarations at the same location are rejected as malformed.
- Input limits: at most `2,000` group declarations and `5,000` alert declarations per
  inventory, identifier length `512`, relative file path length `1,024`, duration string
  length `64`, and individual and computed millisecond durations at most
  `Number.MAX_SAFE_INTEGER`.
- Output limits: at most `1,000` entries in `delayed`, `1,000` entries in `unresolved`, and
  `50` locations per location list on unresolved records, sorted deterministically before
  truncation with explicit `total*` counts and `*Truncated` flags.

## Verification

Run from the repository root with Node 24 and workspace dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/prometheus-alert-hold-sampling.test.ts --maxWorkers=1 --reporter=verbose
```

## Evidence limits

- Evidence ceiling is `static_tool`; results reflect only caller-normalized static rule and
  group configuration metadata.
- This helper does not parse YAML, evaluate PromQL expressions, execute `promtool`, inspect
  `prometheus.yml`, or verify runtime wiring.
- Calculations measure only the earliest eligible firing tick relative to the first true
  evaluation sample. They do not model phase lag before the first true sample, scrape
  cadence, `query_offset`, `keep_firing_for`, evaluation overruns or scheduler jitter, rule
  reloads, Alertmanager routing/grouping waits, or runtime outage impact.
- Policy acceptability is not evaluated (`policyDecision: 'not_evaluated'`), and no release
  gates, thresholds, or public package exports are changed.
