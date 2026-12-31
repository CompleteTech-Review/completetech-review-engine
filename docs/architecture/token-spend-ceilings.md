# Offline token spend ceiling comparisons

`compareTokenSpendToCeilings` extends CostWise's offline token cost estimates by comparing absolute `before` and `after` projected spend against explicit caller-supplied per-currency spending limits for the same workload. It reuses [`estimateTokenCosts`](token-cost-estimate.md) and [`estimateTokenTotals`](token-estimate-totals.md) directly for validation, revision-specific `TokenRate` lookup, and exact bounded rational arithmetic.

## Behavior and exact arithmetic

- **Absolute projections, not deltas:** For every supplied projection, the helper evaluates `0 -> before` and `0 -> after` through `estimateTokenTotals` so unchanged high spend is captured alongside increases and reductions.
- **Per-currency grouping:** Spend and ceiling comparisons are grouped by uppercase three-letter currency code in lexicographical order. Currencies are never converted or combined.
- **Exact fractional minor units:** Each ceiling is supplied as a canonical unsigned `maxMinorNumerator` and positive `denominator` (up to 30 digits each). Exact `BigInt` fractions bounded to 512 decimal digits (`TOKEN_SPEND_CEILINGS_MAX_DIGITS`) are used for comparisons and overage calculations (`max(0, spend - ceiling)`), preserving single fractional minor-unit overages. Exact equality (`spend === ceiling`) is within the ceiling.
- **New vs. existing overages:** When coverage is complete:
  - `before <= ceiling` and `after > ceiling` reports `new-overage`.
  - `before > ceiling` and `after > ceiling` reports `existing-overage` (including unchanged high spend and reductions that remain above the ceiling).
  - `before <= ceiling` and `after <= ceiling`, or `before > ceiling` and `after <= ceiling`, reports `within-ceiling` (with `beforeExceeded: true`, `afterExceeded: false`, and `beforeOverage` retained for resolved overages).
  - Currencies with projections but no supplied ceiling report `no-ceiling`.
- **Missing rates and revision mismatches:** Missing or revision-mismatched rates on any nonzero `before` or `after` projection emit a deduplicated `missing-price` diagnostic and mark the report `coverage: 'partial'`, `partial: true`. Because unpriced spend has unknown currency and non-negative cost, any currency whose known spend is at or below its ceiling receives `beforeExceeded` / `afterExceeded` as `null` and `status: 'uncertain'`; it cannot produce a `within-ceiling` conclusion. Known spend strictly above a ceiling still records `true` because true spend is at least as large as the priced subset. Zero-token projections without a rate stay `complete`.
- **Bounded and deterministic:** At most 1,000 rates, 1,000 projections, and 1,000 ceilings are accepted (`TOKEN_SPEND_CEILINGS_MAX_ITEMS`). Duplicate currency ceilings, malformed fields, and sparse arrays throw `invalid normalized input`. Arithmetic exceeding 512 digits throws `arithmetic limit exceeded`. Outputs are invariant to input order, do not mutate inputs, and drop unknown extra properties.

## Offline limits

This helper performs offline arithmetic only:

- It does not provide default prices, fetch exchange rates, perform currency conversion, post charges, or make admission decisions.
- It does not execute external tools, sandboxes, proxies, or live billing/CI integrations.
- It is not re-exported from `packages/evidence/src/index.ts`; package-root exports and live Tier 0 integration remain out of scope.
- Owner confirmation of permitted pricing-API access, spending-limit policy, and admission enforcement remains open (see `#580` / `#129`).
