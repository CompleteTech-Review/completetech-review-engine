# Joint observation coverage for combined preset metrics

`presetJointObservationCoverageReport` in
`packages/evaluation/src/preset-joint-observation-coverage.ts` is an internal offline
companion report alongside `combinedPresetMetricsReport`. It shows whether the same
completed evaluation cases in each exact corpus and versioned agent/preset/model group
contribute both actual cost and verified first-review timing.

`combinedPresetMetricsReport` reports cost coverage (`costCoverage.observedCases`) and
first-review durations (`firstReview.durationsMs`) separately. Two groups can therefore
have identical marginal totals while measuring completely different cases (for example,
2 of 4 cases with both observations versus 2 cost-only and 2 duration-only cases).

## Snapshot and validation

The helper accepts `CombinedPresetMetricsInput` and takes a single detached plain-data
snapshot of `evaluations`, `mappings`, `observations`, `admissions`, `publications`,
`asOfMs`, and `deadlineMs` before delegating validation to `combinedPresetMetricsReport`.
Proxies, getters, sparse arrays, extra properties, symbol keys, `toJSON` hooks, and
non-JSON or unsafe numeric values are rejected.

All existing identity and evidence rules are enforced by `combinedPresetMetricsReport`
and its underlying helpers:

- Receipt configuration digests, evidence digests, and completed-run metrics must be
  valid; conflicting receipts for the same `runId` are rejected while canonical replays
  are deduplicated.
- Mappings must target completed runs and matching presets; duplicate mappings,
  duplicate cost observations, and duplicate `reviewRunId` values are rejected.
- Admissions must match `runId`, `caseId`, `corpusDigest`, `configurationDigest`, and
  `headDigest`, with `admittedAtMs <= asOfMs` and valid `failedAtMs`.
- Verified publications must be bound to an admission, have a non-empty trimmed
  `receiptId`, and satisfy `publishedAtMs >= admittedAtMs`. Repeated publications with
  the same `(binding, receiptId)` are deduplicated when `publishedAtMs` matches and
  rejected when it differs.

## Denominators and buckets

Within each exact versioned group `(corpusDigest, agent, agentVersion, preset,
presetVersion, model, modelVersion)`, the joint-coverage denominator is
`jointCoverage.completedCases`: the count of recorded cases belonging to completed runs
(`outcome.status === 'completed'`) after deduplicating canonical replays by `runId`.

Each completed case is matched by `(runId, caseId)` for actual cost and by the full
five-tuple `(runId, caseId, corpusDigest, configurationDigest, headDigest)` for
admissions and verified publications, so reused case names across configurations or runs
never collide. It is placed in exactly one bucket:

- `both`: has an actual cost observation and at least one verified publication with
  `publishedAtMs <= asOfMs`.
- `costOnly`: has an actual cost observation, but no verified publication at or before
  `asOfMs` (missing admission, pending, failed, or published only after cutoff).
- `durationOnly`: has at least one verified publication with `publishedAtMs <= asOfMs`,
  but no actual cost observation.
- `neither`: has neither an actual cost observation nor a verified publication at or
  before `asOfMs`.

Invariant per group:

`both + costOnly + durationOnly + neither === jointCoverage.completedCases === completedCases`

`both + costOnly === costCoverage.observedCases`

Measured zero values are preserved: an observation with `actualMicros: 0` counts as
having actual cost, and a verified publication with `publishedAtMs === admittedAtMs`
(`durationMs: 0`) counts as having first-review timing.

Publisher retries (multiple distinct `receiptId` values for the same case) and
identical duplicate publications count the case at most once.

## Incomplete runs

Incomplete runs (`failed`, `cancelled`, `timed_out`, `incomplete`) are preserved in
`incompleteRuns` and excluded from `completedCases` and the four `jointCoverage`
buckets. Note that `firstReview` continues to reflect the underlying report's contract,
so `firstReview.durationsMs.length` can exceed `both + durationOnly` if an incomplete
run has independently supplied admission and verified publication evidence.

Scoring formulas, pricing calculations, regression gates, stored receipts, and the
`combinedPresetMetricsReport` output shape remain unchanged. This helper performs no
I/O and does not authenticate caller-supplied evidence.
