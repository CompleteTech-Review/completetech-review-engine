# Offline token rate revision impact

`compareTokenRateRevisionImpact` compares caller supplied synthetic rates for an explicitly bound old and new model revision at the same input and output token counts. Each price is evaluated through `estimateTokenCosts`, retaining its model, revision, currency and denominator in the result. Input and output cost changes are returned independently, with an exact combined change across different rate denominators.

Rates, revision bindings and counts use the token estimator's validation: canonical unsigned decimal strings are limited to 30 digits, identifiers are bounded, and duplicate model/revision rates are rejected. Pair IDs must be unique. Rational arithmetic is reduced and bounded to 512 decimal digits; exceeding the bound throws `arithmetic limit exceeded`. Results are sorted by pair ID and do not mutate caller input.

A missing old or new price yields a `missing-price` diagnostic with no comparison. A currency mismatch yields `incompatible-currency` and no measured amount. Zero token counts with both prices produce exact zero changes. The helper is internal and does not fetch prices, select providers, convert currencies, bill usage or claim actual spend. Provenance and rates are caller supplied and are not authenticated.
