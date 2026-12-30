# Offline stage token estimate breakdown

`estimateTokenBreakdown` attributes caller supplied token projections to named review stages. Each observation has a bounded stage identifier, a globally unique bounded observation ID, and a projection for one exact model revision. Rates are caller supplied and use the same exact revision identity as [`estimateTokenCosts`](token-cost-estimate.md). No prices are looked up and no billing or cost policy is applied.

## Coalescing and stage reports

Observations are grouped by stage and exact `(model, revision)`. For each identity, input and output `before` counts are summed separately from input and output `after` counts, using integer arithmetic; this preserves a single projection's token delta when several observations cover that model revision in one stage. Coalesced values must remain canonical unsigned decimal counts within the estimator's 30 digit limit. The resulting unique projections are passed to `estimateTokenTotals` independently for every stage, so its validation, exact fractional minor-unit arithmetic and per-stage missing-price diagnostics are reused. Repeated model revisions in different stages remain attributed to those separate stage summaries.

Stages are sorted by stage identifier. Each stage carries the full totals report, including `coverage`, `partial`, and diagnostics; an unpriced changed revision is therefore visible on the stage that supplied it. Empty stages are not emitted. The report's `grossByCurrency` is the exact sum of stage `added` and `reduced` totals, kept separate and sorted by currency. These gross figures reconcile the stage summaries before any net amount is calculated. Different currencies are never combined, and the report does not calculate a net.

## Input bounds and evidence

- At most 1,000 observations and 1,000 rates are accepted. Observation IDs must be unique across the input. Identifiers and token counts follow `estimateTokenCosts` syntax and length rules.
- Coalesced token counts cannot exceed 30 decimal digits. Gross rational arithmetic bounds intermediate and final numerators and denominators to 512 decimal digits; exceeding the bound throws `arithmetic limit exceeded`.
- Inputs are not mutated and unknown extra properties are not copied into output. Invalid normalized input throws `invalid normalized input`.
- The report has `evidenceLevel: 'static_tool'`, which is an evidence ceiling for this offline calculation. It does not assert that an external tool, test, drill or load test ran. Caller supplied provenance and rates are not authenticated or validated against a provider; the suite uses fictional rates only.

This helper does not fetch prices, infer applicable rates, convert currencies, establish spend, create billing records or implement cost policy. Pricing access, integration and any owner decisions described by issue #580 remain open.
