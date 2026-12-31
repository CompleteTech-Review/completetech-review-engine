# Token cost volume envelope

`estimateTokenCostVolumeEnvelope` is an internal offline projection over caller supplied token projections, synthetic rates and inclusive bounded integer call ranges. It delegates rate and projection validation and per-call token arithmetic to `estimateTokenCosts`, then scales each independent item's exact added and reduced amounts by the endpoint chosen from that item's signed per-call net change. It combines lower and upper results separately by currency using exact bounded fractions, preserving added and reduced amounts as well as signed net deltas.

Items have unique caller supplied IDs, and call endpoints are canonical nonnegative decimal strings with at most 30 digits. Rates and items are capped at 1,000. Missing prices remain diagnostics and mark coverage partial; unpriced items contribute no invented amount. Currency groups and diagnostics are deterministic. Inputs are not mutated, and no pricing service, tokenization, billing or currency conversion is performed. The evidence ceiling is `static_tool`.

The bounds assume each item's call count can vary independently within its supplied inclusive range. The caller must establish that the item definitions, supplied rates and ranges are appropriate for the workload. This helper does not verify workload completeness or live costs.
