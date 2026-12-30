---
'@ctr/evidence': minor
---

Add an offline per-currency token estimate totals helper (`packages/evidence/src/token-estimate-totals.ts`) that aggregates `estimateTokenCosts` output into exact, bounded, serializable minor-unit fractions with separate added and reduced totals, preserved provenance and missing-price diagnostics, and explicit partial-coverage reporting.
