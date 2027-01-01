# JourneyWise required analytics callers corpus v1

The [six synthetic cases](../../fixtures/evaluation/analytics-required-callers-corpus-v1/corpus.json)
exercise [`compareAnalyticsRequiredPropertyAdditions`](../architecture/analytics-required-property-additions.md)
on normalized schemas and emissions. Four comparisons produced **9 schema obligations
and 4 confirmed caller omissions**. One older failure persisted.

An obligation means the old caller would fail a new requirement. A confirmed
omission means a previously valid caller still lacks a required field after the
edit. For example, `mixed-rollout` adds required `channel` and makes `currency`
mandatory on `checkout_completed`. Both fields remain optional on `checkout_started`.

| Caller in `mixed-rollout`    | Lines before → after | New obligations   | Confirmed omissions |
| ---------------------------- | -------------------- | ----------------- | ------------------- |
| `standard`                   | 12 → 36              | currency, channel | None                |
| `express`                    | 36 → 12              | currency, channel | currency, channel   |
| `retry`                      | 57 → 65              | currency, channel | currency            |
| `cart` on `checkout_started` | 17 → 24              | None              | None                |

In `coordinated-update`, the cart caller supplies `currency` as it becomes required.
In `supplied-in-advance`, the caller already includes it, so all three lists are empty.
In `already-invalid`, two callers swap lines and both lack the newly required
`currency`. Only `kiosk` was valid before the change. The missing `cart_id` at
`legacy` remains a persistent failure.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/analytics-required-callers-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The expected labels were written by hand from the schemas and caller inventories,
independently of checker output. The
[test](../../packages/evidence/test/analytics-required-callers-corpus.test.ts)
matches each label at most once by case, result group, event, property, stable
`siteId` and diagnostic code. It checks the path and line separately against
the old site for obligations and persistent failures and the updated site for
omissions.

| Complete comparisons | True positives | Extras | Misses | Precision |  Recall |
| -------------------- | -------------: | -----: | -----: | --------: | ------: |
| Schema obligations   |              9 |      0 |      0 |   9/9 = 1 | 9/9 = 1 |
| Confirmed omissions  |              4 |      0 |      0 |   4/4 = 1 | 4/4 = 1 |
| Persistent failures  |              1 |      0 |      0 |   1/1 = 1 | 1/1 = 1 |

Changing just the event, property or caller on the expected `express` currency
omission leaves two matches, one miss and one extra in `mixed-rollout`.
Precision and recall both fall to 2/3. A separate test duplicates one
observation, giving precision 3/4 and recall 3/3.

## Cases outside the scores

- In `dynamic-spread`, the spread may supply `currency`. The replay checks the
  exact `inconclusive` diagnostic and `dynamic-properties` reason in both
  `newObligations` and `newlyProvenOmissions`. This case stays unresolved.
- In `new-caller`, adding `quick-buy` to the coordinated example changes the
  set of site IDs. The checker rejects the inventory with
  `incomplete emission inventory`. The new caller has no baseline for comparison.

These local results cover only the offline helper at `model_inferred`.
They do not measure source extraction, runtime delivery or JourneyWise agent
quality. The external `completetech-review-evals` corpus, owner-set evaluation
floor and CI regression policy remain outside this replay.
