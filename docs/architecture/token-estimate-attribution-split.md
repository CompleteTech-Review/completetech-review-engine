# Offline token estimate attribution split

`splitTokenEstimateAttribution` decomposes the cost delta between before and after token counts when the bound model revision also changes. It uses only caller supplied rates and counts and prices each valuation through `estimateTokenCosts`.

The attribution order is fixed. First, the volume contribution prices the change in counts at the old revision's rates: old rates at after counts minus old rates at before counts. Then, the rate contribution prices the after counts at both revisions: new rates at after counts minus old rates at after counts. For each token side, `volume + rate = total`, and the combined input and output totals equal the full after/new minus before/old cost delta. Input and output remain separate so opposing effects do not disappear in a net value.

Pairs bind unique IDs to exact old and new model/revision identities and provide canonical unsigned decimal token counts. Rates and pairs are limited to 1,000 entries, identifiers are bounded, counts have at most 30 digits, and duplicate rates or pair IDs are rejected. Exact signed fractions are reduced and bounded to 512 decimal digits; exceeding an arithmetic bound throws `arithmetic limit exceeded`. Output comparisons and diagnostics are sorted by pair ID. Missing either price produces `missing-price`; different currencies produce `incompatible-currency`, with no comparison emitted. Caller inputs are not mutated and unknown fields are not copied.

The result preserves sanitized caller repository and revision provenance and declares `evidenceLevel: 'static_tool'`, the ceiling of the underlying estimator. Rates and provenance are not authenticated. This helper does not select models, fetch prices, convert currencies, bill usage or establish actual spend.
