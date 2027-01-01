# Preset PR macro quality

`presetPrMacroQualityReport` is an internal evaluation helper built over
`presetPrFindingRatesReport`. It retains that report's corpus and fully versioned
agent, preset, and model groups, per run and repository PR rows, and separate
unmapped finding totals. It is not added to the package's public exports.

For precision and recall independently, each group reports the number of mapped PR
rows with a defined rate, the number excluded because that metric's denominator is
zero, the arithmetic mean of defined per PR rates, and the pooled rate from summed
mapped true positives and the metric's denominator. A metric with no eligible rows
has a `null` arithmetic mean; a zero pooled denominator has a `null` pooled rate.
Unmapped counts remain visible in `unmapped` but do not contribute to either PR
average or the mapped pooled rate. Rows from separate runs remain separate even
when repository and PR number match. Exact replayed receipts count once through the
underlying report.

For example, suppose one PR has TP=90, FP=10, FN=10, while a second has TP=0,
FP=1, FN=1. Their precision rates are 0.90 and 0, so the arithmetic PR mean is
0.45. Pooled precision is `(90 + 0) / (90 + 0 + 10 + 1) = 90/101`, about 0.891.
Their recall rates also average to 0.45, while pooled recall is
`(90 + 0) / (90 + 0 + 10 + 1) = 90/101`. The mean gives each eligible PR equal
weight; pooling gives each finding equal weight through the summed denominators.

This report does not change canonical evaluation scores, regression policy, or
public exports. Mapping authenticity and tenant isolation remain the caller's
responsibility.
