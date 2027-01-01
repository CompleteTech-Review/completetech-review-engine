# Browser cohort feature loss

`assessBrowserCohortFeatureLoss` compares explicit journey feature sets against two caller supplied support tables over one fixed browser/version target roster. Each journey and target receives a retained, newly supported, newly unsupported, or unresolved disposition. A newly unsupported journey lists every feature that changed from supported to unsupported, including simultaneous losses even when other features gained support.

Journey feature sets are the canonical required roster for both revisions. Duplicate feature declarations within a journey, duplicate journey IDs, and duplicate browser/version targets are rejected. Missing entries, partial or unknown support, missing table revisions, and conflicting entries remain unresolved; they are never treated as unsupported. Target identity is the exact browser and version pair, and result order follows the supplied journey and target order. Table entry order does not affect results.

Inputs are bounded to 1,000 journeys and targets, 1,000 distinct features, and 10,000 feature-target comparisons. This is offline evidence from normalized inputs only. It does not download browser data, run browsers, establish that tables or rosters are complete, or authenticate their provenance. The evidence ceiling is `static_tool`.
