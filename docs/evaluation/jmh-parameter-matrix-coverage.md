# JMH parameter matrix coverage

`packages/review/src/jmh-parameter-matrix-coverage.ts` is an internal offline
helper that checks PerfLens JMH comparison coverage against a bounded explicit
roster of expected selections before presenting comparison results.

It is intentionally not exported from `@ctr/review`.

## Behavior

- Accepts a bounded roster (`expectedSelections`, up to 256 entries), optional
  authorized `baseline` and `current` JMH reports (up to 1000 results each), and
  per-selection `attestations`.
- Distinguishes benchmark name, JMH mode (`thrpt`, `avgt`, `sample`, `ss`),
  canonical parameter key/value pairs, and score units. Reordered parameter keys
  and omitted versus empty `params` objects map to the same canonical selection.
- Rejects duplicate expected selections, duplicate attestations, duplicate report
  samples for the same benchmark/mode/parameter/unit tuple, prototype-polluting
  parameter keys, and `finding.headSha` scope mismatches.
- Reports each expected selection as `both`, `baseline_only`, `head_only`, or
  `neither`, and marks `unitMismatch` when a matching benchmark/mode/parameter
  row is observed with a different `scoreUnit`.
- Reuses `assessPerfLensJmhComparison` only for exact `both` matches without
  unit mismatches and with an exact matching attestation. Sibling parameter
  combinations never share attestations.
- Leaves all binding verification and evidence promotion with
  `assessPerfLensJmhComparison`.
- Drops raw profiler data, secondary metrics, and JVM/environment metadata, runs
  no live benchmarks, and defines no regression thresholds.

## Local verification

```bash
pnpm --filter @ctr/review exec vitest run --pool=forks --maxWorkers=1 test/jmh-parameter-matrix-coverage.test.ts
```

## Limits

This helper only assesses already normalized, caller-authorized offline JMH
records. Live benchmark collection, CI upload authentication, freshness checks
from upstream dependencies, and any owner decisions about regression thresholds
remain out of scope.
