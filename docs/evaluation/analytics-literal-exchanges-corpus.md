# JourneyWise analytics literal exchanges corpus v1

`fixtures/evaluation/analytics-literal-exchanges-corpus-v1/corpus.json` is a
versioned synthetic replay for the unchanged-schema caller-change blind spot. It
runs the existing `compareAnalyticsEnumEmissionFit` helper with independently
hand-labeled expected findings and uncertainties.

## Cases and coverage

| Case                            | Label  | Coverage                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `exchange-with-dynamic-unknown` | Seeded | `checkout` and `signup` exchange between events that both use property `source`. Both remain permitted by the global value histogram, but each is invalid for its specific event. `checkout-main` moves to `src/flows/checkout.ts:44`; an unchanged, already-incompatible `legacy` emission stays persistent. A dynamic emission beside the invalid literal remains uncertain. |
| `shared-values-clean`           | Clean  | Both events emit `shared`, which their respective schemas allow.                                                                                                                                                                                                                                                                                                               |

The base and head schema inventories are identical. The exchange case has the
same literal histogram on each side (`checkout`, `legacy`, `signup`), so only
caller-to-event attribution identifies the two new defects. Finding labels match
one to one by case, code, event, property, emission identity, value, and head
path and line. Uncertainty labels are scored separately by case, reason, event,
property, identity, path, and line.

## Local replay and denominators

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/analytics-literal-exchanges-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The seeded exchange yields 2 true positives, 0 false positives, and 0 misses:
precision is `2/2`, recall is `2/2`. The dynamic emission yields 1 uncertainty
true positive, 0 false positives, and 0 misses, scored outside finding precision
and recall. The clean case has 0 findings and 0 uncertainties; the unknown seeded
case cannot receive clean credit. Perturbing one expected finding's head line
produces 1 true positive, 1 false positive, and 1 miss, demonstrating that the
one-to-one scorer rejects a wrong label.

## Scope and limits

This measures local behavior of `compareAnalyticsEnumEmissionFit` on synthetic,
caller-normalized inventories and emissions. It does not measure extraction
coverage, JourneyWise agent quality, external datasets, production traffic, or a
quality floor. External evaluation data, quality floors, and CI gates remain
unchanged; an owner decision is still needed to set any floor or gate.
