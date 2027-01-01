# Preset repository weighting

`presetRepositoryWeightingReport` extends the offline preset PR finding rate report
with repository level precision and recall for each corpus and versioned group. It
normalizes repository names with trim and lowercase, pools mapped PR counts across
the group's runs within each repository, then computes rates from those counts.

The `pooled` rates combine mapped findings from all repositories. The
`equalRepositoryMean` rates average only repository rates that have a nonzero
denominator for that metric. `eligibleRepositories` gives the precision and recall
denominators separately. Per repository, a rate with no predictions or no expected
findings is `null`; a group with no eligible repositories has a `null` mean. The
parent report's `unmapped` counts remain visible and are excluded from repository
rates.

The helper consumes `presetPrFindingRatesReport`, so completed receipt replay
deduplication, versioned group identity, mapping validation and distinct mapped PR
reviews follow the parent's established rules. The added report is descriptive;
existing headline metrics and release gates are unchanged. Synthetic offline tests
establish aggregation and order invariance, but do not establish production
repository coverage or a quality target.
