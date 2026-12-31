# Currency Estimate Corpus v1 (CostWise)

Offline evaluation fixtures for `estimateTokenTotals` (`@ctr/evidence`). All rates, projections, and provenance values are synthetic and pinned in versioned JSON files. No live pricing API, exchange rate service, or external network call is used.

## Files

- `corpus.json` — Versioned input cases only (`provenance`, `rates`, `projections`).
- `expected.json` — Independently authored expected labels (`missingPrices` keyed by `model` and `revision`), `coverage` / `partial` flags, counts, and exact reduced per-currency fractions. Kept separate from `corpus.json` and from computed output.
- `README.md` — Replay instructions, hand-calculated derivations, and limitations.

## Replay

Run the evidence test file with a single worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/currency-estimate-corpus.test.ts --maxWorkers=1
```

The test:

1. Validates that `corpus.json` and `expected.json` share the exact set of case IDs with no missing or repeated IDs.
2. Runs `estimateTokenTotals` on every case in `corpus.json`.
3. Asserts exact per-currency `added` and `reduced` fractions, `coverage`, `partial`, `estimateCount`, and `missingPriceCount` separately from label scoring.
4. Scores `missing-price` diagnostics by exact `(model, revision)` match once per label, reporting precision, recall, and `unscoredCases`.
5. Verifies the scorer rejects missing/repeated case IDs, tracks unscored cases, and detects a wrong label.

## Cases and hand-calculated fractions

| Case ID                                 | Kind      | Coverage | Expected `missing-price` labels                                              |
| --------------------------------------- | --------- | -------- | ---------------------------------------------------------------------------- |
| `seeded-missing-revision-nearby-priced` | seeded    | partial  | `(model-alpha, rev-2026-04-unpriced)`                                        |
| `corrected-revision-all-priced`         | corrected | complete | none                                                                         |
| `clean-sub-minor-multicurrency`         | clean     | complete | none                                                                         |
| `clean-zero-change-unpriced`            | clean     | complete | none                                                                         |
| `seeded-two-missing-partial-only`       | seeded    | partial  | `(model-alpha, rev-2026-05-unpriced)`, `(model-epsilon, rev-2026-05)`        |

### Hand-calculated derivations

1. **`seeded-missing-revision-nearby-priced`**
   - `model-alpha@rev-2026-03` (USD): `+1` input → `3/1000` added; `-1` output → `7/1000` reduced.
   - `model-alpha@rev-2026-04-unpriced` (no rate): `+2` input → `missing-price` diagnostic (nearby `rev-2026-03` is priced, so revision matching must stay exact).
   - `model-beta@rev-2026-04` (EUR): `+1` input → `1/3000` added; `-1` output → `2/3000 = 1/1500` reduced.
   - `model-gamma@rev-2026-04` (JPY): `+1` output → `11/1000` added; `0/1` reduced.
   - `model-delta@rev-2026-04` (USD): `+1` input → `1/600` added; `-1` output → `1/600` reduced.
   - USD totals: added `3/1000 + 1/600 = 14/3000 = 7/1500`; reduced `7/1000 + 1/600 = 26/3000 = 13/1500`.

2. **`corrected-revision-all-priced`**
   - Adds pinned USD rate for `model-alpha@rev-2026-04-unpriced` (`4/1000` input): `+2` input → `8/1000`.
   - USD total added: `7/1500 + 8/1000 = 38/3000 = 19/1500`; reduced stays `13/1500`. EUR and JPY unchanged.

3. **`clean-sub-minor-multicurrency`**
   - `model-x@rev-c1` (EUR): `+1` input → `1/1000000`; `-1` output → `3/1000000`.
   - `model-y@rev-c1` (EUR): `+2` input → `2/1500000 = 1/750000`; `-1` output → `2/1500000 = 1/750000`.
   - EUR totals: added `3/3000000 + 4/3000000 = 7/3000000`; reduced `9/3000000 + 4/3000000 = 13/3000000`.
   - GBP (`model-z@rev-c1`): `+3` input → `21/1000`; `-2` output → `26/1000 = 13/500`.
   - USD (`model-w@rev-c1`): `+1` input → `1/1000`; reduced `0/1`.

4. **`clean-zero-change-unpriced`**
   - `model-unchanged@rev-u1` (no rate): delta is zero, so no `missing-price` diagnostic and coverage stays `complete`.
   - EUR (`model-priced-eur@rev-u1`): added `0/1`; reduced `2/4 = 1/2`.
   - USD (`model-priced-usd@rev-u1`): added `1/6`; reduced `5/6`.

5. **`seeded-two-missing-partial-only`**
   - `model-alpha@rev-2026-03` (USD): `+2` input → `6/1000 = 3/500`; `-1` output → `7/1000`.
   - `model-alpha@rev-2026-05-unpriced` (no rate): `missing-price`.
   - `model-epsilon@rev-2026-05` (no rate): `missing-price`.
   - `model-eta@rev-2026-05` (EUR): `+1` input → `1/2000`; `-1` output → `3/2000`.

## Limitations

- These fixtures exercise offline arithmetic and exact diagnostic reporting in `estimateTokenTotals` only. They do not call any live pricing API, provider billing endpoint, exchange-rate feed, or CI tool pack.
- Every rate and token delta is synthetic. Sub-minor fractions are chosen to expose early-rounding bugs, not to reflect real vendor pricing.
- Local results from this corpus **cannot** establish an approved CostWise evaluation floor and **cannot** change the external evaluation gate.
- Owner decisions and blocked prerequisites for issue `#583` remain open: quality target ADR (`#413`), replay harness (`#409`), specialist rubric/prompt (`#579`), and Tier 0 pricing-API/proxy policy (`#580`).
