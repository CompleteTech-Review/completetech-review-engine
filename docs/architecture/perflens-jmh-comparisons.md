# PerfLens JMH comparisons

`packages/review/src/perflens-jmh-comparisons.ts` provides the private offline
adapter `assessPerfLensJmhComparison`. It connects sanitized JMH JSON benchmark
results to the existing `assessPerfLensComparison` helper without adding a
public export to `@ctr/review`, executing Java, or changing live ingestion,
credentials or publication.

## Selection and validation

The caller supplies:

- the authorized review `scope`, `finding`, `reviewId` and `complete` flag;
- an independent `selection` specifying `benchmark`, `mode` (`thrpt`, `avgt`,
  `sample` or `ss`), optional `params` map and expected `units`;
- optional `baseline` and `current` result sets, each bound to a 40-character
  lowercase commit SHA;
- a separately trusted `binding` naming `baselineRevision`, `reviewId`,
  `headSha`, `findingId`, `outcome`, `source`, `evidenceRef`, `origin`, `tier`
  and `units`.

Parameter sets are canonicalized by sorted keys, so reordered keys (and omitted
versus empty `params`) resolve to the same deterministic metric identifier.
Multiple parameter values for the same benchmark and mode (for example, two input
sizes) are supported as long as the selector matches at most one sample in each
revision.

The adapter rejects:

- non-finite `primaryMetric.score` values (`NaN`, `Infinity`, `-Infinity`);
- ambiguous duplicate samples matching the selected benchmark, mode and
  canonical parameter set within a revision;
- unexpected parameter keys on samples matching the selected benchmark and mode,
  and prototype-polluting parameter keys (`__proto__`, `constructor`,
  `prototype`);
- mismatched `scoreUnit` or `binding.units` values.

## Delegation and output boundaries

Score values are never compared against a threshold and no units are converted.
The caller's verified `binding.outcome` and finding association are passed
through to `assessPerfLensComparison` with `tool: 'jmh'`. Missing baseline or
current samples delegate as incomplete snapshots (`availability is unknown`).
Stale heads, stale baselines or mismatched review/finding bindings delegate to
`assessPerfLensComparison`, which treats them as inconclusive and leaves the
finding's evidence level unchanged.

Profiler output and runtime environment fields present in sanitized JMH records
(such as `secondaryMetrics`, `jvm`, `jvmArgs`, `jdkVersion`, `vmName`,
`vmVersion`, `jmhVersion`, `rawData` and `scorePercentiles`) are ignored during
parsing and never returned. The returned object contains only `evidenceLevel`,
`evidenceRefs`, `card` and `summary`.

## Limits and open work

- This module is offline only and does not run JMH or authenticate producer
  reports.
- Live ingestion, upload freshness, credential handling and publication remain
  unchanged and depend on the engine and Action maintainers.
