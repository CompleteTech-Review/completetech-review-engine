# Preset latency cost pairs

`presetLatencyCostPairs` is an internal offline report that adds actual cost and
verified first review latency to the existing preset PR overlap measurement.

## Semantics

- It preserves the overlap report's corpus and agent, preset, and model version
  grouping and its four coverage totals.
- A PR appears in `pairs` only when every mapped completed case has one validated
  cost observation and the PR has at least one verified publication by `asOfMs`.
- `actualMicros` is the safe integer sum of each mapped observation exactly once.
  Zero is a measured cost. A sum outside JavaScript's safe integer range is rejected.
- `durationMs` and `late` come from the earliest verified review selected by
  `reviewLatencyByPullRequest`, with its deterministic tie break. Repository and PR
  identity must match the cost mapping.
- Reordering evaluations, mappings, observations, admissions, or publications does
  not change the paired values. Corpus and configuration version fields are retained.

This helper is internal and makes no network or database calls. It does not alter
pricing calculations or quality gates. Inputs remain caller supplied offline evidence;
live delivery and production latency are not established by this report.
