# Token cost model substitution

`compareTokenCostModelSubstitution` is an internal offline comparison in `@ctr/evidence` that estimates the cost change of replacing one model revision with another for the same logical workload. It accepts explicit paired workload identities, per-side projected input and output token counts, and revision-specific `TokenRate` records, and delegates rate validation and token-cost arithmetic to `estimateTokenCosts`.

For each complete pair whose old and new rates share a currency, the helper computes exact reduced fractions across potentially differing rate denominators and decomposes the total change into two additive terms:

- `rateEffect`: cost of the old workload volume at the new rate minus `oldCost` (`(r_new - r_old) * q_old`).
- `volumeEffect`: `newCost` minus the cost of the old workload volume at the new rate (`r_new * (q_new - q_old)`).
- `totalChange`: `newCost - oldCost`, which equals `rateEffect + volumeEffect` identically including opposite-sign terms, unchanged totals, and zero usage.

Per-currency `totals` sum only complete pairs. Pairs with a missing old or new rate revision emit a `missing-price` diagnostic (including which side or sides are missing, even when usage is zero) and pairs with mismatched currencies emit an `incompatible-currency` diagnostic. Both remain visible in `diagnostics`, mark `coverage` as `partial` (`partial: true`), and are excluded from `comparisons` and `totals`.

## Input bounds

- `rates` and `pairs` arrays are each capped at 1,000 entries; sparse arrays are rejected.
- Identifiers (`id`, `model`, `revision`, provenance fields) must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.
- Token counts and rate fields follow `estimateTokenCosts` rules: canonical unsigned decimal integer strings of at most 30 digits, nonzero `tokensPerRate`, and 3-letter uppercase ISO currency codes.
- Duplicate pair IDs and duplicate `(model, revision)` rate entries throw `invalid normalized input`.
- Exact rational numerators and denominators (and intermediate addition products) are bounded to 512 decimal digits; exceeding the bound throws `arithmetic limit exceeded`.
- Caller inputs are snapshotted without mutation, and comparisons, totals, and diagnostics are sorted deterministically.

## Evidence limitations

- This helper is internal and offline only; it does not call providers, fetch live prices, convert currencies, or make billing decisions.
- Provenance, workload pairings, token projections, and `TokenRate` records are caller-supplied and unauthenticated.
- The evidence level ceiling is `static_tool`. It does not imply that live evaluations, load tests, or runtime drills executed.
