# Matched review costs

`matchedReviewCostsReport` compares actual observed cost for the exact pull request
cohort selected by `presetPairedQualityShift`. It requires the same pinned corpus,
agent, and preset, and inherits that report's exact repository, pull request,
case, and head matching rules. Cost observations are validated by
`baselineCostEvidenceReport`; only `actualMicros` contributes to totals.

Each matched pull request reports left and right actual microdollar totals and the
signed difference (right minus left). Coverage is complete only when every
completed mapped case for both configurations has an actual cost observation. An
incomplete pair reports null totals and is excluded from both means. The mean
denominator is the number of complete pairs, so both sides use identical
membership. A complete zero spend remains zero.

These totals describe only the paired quality cohort. They are not whole preset
totals: preset level cost reports may include pull requests that have no exact
counterpart or whose case and head membership differs. This offline report uses
caller supplied, tenant-isolated receipt, mapping, and cost evidence; it does not
authenticate observations or connect to a live billing integration.
