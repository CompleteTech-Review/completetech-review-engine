# Preset inline volume quantiles

`presetInlineVolumeQuantilesReport` in
`packages/evaluation/src/preset-inline-volume-quantiles.ts` derives p50, p90 and
p95 from `inlineVolumeDistributionReport`. Each group's denominator is the
number of distinct mapped PRs per evaluation run. Multiple mapped cases for the
same PR contribute their comment counts to one observation; zero-comment PRs
remain observations. Groups retain exact corpus, agent, preset and model version
identity, and repeated receipts follow the source report's deduplication.

Percentiles use nearest rank: for `n` reviews and percentile `p`, rank is
`ceil(p * n / 100)`, with ranks starting at one. The selected value includes
its rank and the frequency of that comment count in the full group, making ties
visible. Incomplete mappings and groups with no observed PRs have null quantiles
and status `not_measured`.

Inputs inherit the source report's receipt and mapping validation and size
bounds. The helper performs no I/O and does not add a policy threshold or
production reporting behavior. Caller-supplied mappings and receipt provenance
remain unverified external evidence; offline tests do not establish live GitHub
mapping accuracy or production review quality.
