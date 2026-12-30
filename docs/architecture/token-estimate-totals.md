# Offline per-currency token estimate totals

`estimateTokenTotals` aggregates the output of [`estimateTokenCosts`](token-cost-estimate.md) into exact per-currency minor-unit totals for CostWise. It calls `estimateTokenCosts` directly on caller-supplied projections, pinned rates and provenance, so all input validation, identifier checks, duplicate detection and `static_tool` evidence handling are reused from the existing estimator.

## Behavior and arithmetic bounds

- **Per-currency grouping:** Estimates are grouped by their uppercase three-letter currency code and emitted in lexicographical currency order. Currencies are never converted or combined.
- **Separate added and reduced totals:** Increases (`added`) and reductions (`reduced`) are accumulated independently so simultaneous input savings and output growth never cancel each other out.
- **Exact reduced fractions across unequal denominators:** Each estimate's `minorNumerator / denominator` fraction is reduced with Euclidean `gcd` and combined with exact `BigInt` rational arithmetic across unequal denominators. Zero fractions normalize to `{ numerator: "0", denominator: "1" }`.
- **Serializable output:** Every fraction is serialized as canonical unsigned decimal strings (`{ numerator, denominator }`), avoiding `BigInt` values so the entire result is safe for `JSON.stringify`.
- **Deterministic and permutation-invariant:** Because `estimateTokenCosts` orders estimates by model/revision and `estimateTokenTotals` orders totals by currency code, output is invariant to the ordering of supplied `rates` and `projections`. Inputs are not mutated, and unknown extra properties are dropped.
- **Bounded limits:** At most 1,000 rates and 1,000 projections are accepted (`TOKEN_ESTIMATE_TOTALS_MAX_ITEMS = 1000`, enforced by `estimateTokenCosts`). Every intermediate and final fraction numerator and denominator is bounded to 512 decimal digits (`TOKEN_ESTIMATE_TOTALS_MAX_DIGITS = 512`); exceeding this bound throws `arithmetic limit exceeded` before allocating oversized integers.

## Provenance, diagnostics and partial coverage

The returned object preserves the caller-supplied `provenance` envelope (`repository`, `revision`), `estimatorVersion`, `totalsVersion`, and `evidenceLevel: 'static_tool'`.

Any `missing-price` diagnostics emitted by `estimateTokenCosts` are preserved verbatim. When at least one diagnostic is present, the report sets `coverage: 'partial'`, `partial: true`, and `missingPriceCount` to the diagnostic count. A zero-change projection without a price produces no diagnostic and keeps `coverage: 'complete'`.

## Offline limits

This helper performs offline arithmetic only:

- It does not fetch exchange rates, external pricing catalogs or provider billing data.
- It does not claim actual spend, invoices, reserved capacity, or executed tests, drills or load tests.
- It does not invoke a sandbox, proxy, CI pipeline, or billing integration.
- It is not yet re-exported from `packages/evidence/src/index.ts`; consumers that want a package-root export or live Tier 0 proxy/pricing integration remain out of scope for this change.
- Owner confirmation of permitted pricing-API access, cost-estimate policy, and live tool-pack/proxy integration remains open (see `#580`).
