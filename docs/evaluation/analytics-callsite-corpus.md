# JourneyWise analytics call-site corpus v1

`packages/evidence/test/fixtures/evaluation/analytics-callsite-corpus-v1/corpus.json`
is a versioned offline corpus of six fictional schema-evolution cases paired with
normalized analytics call sites. It is independent of the existing schema-only
baseline (`journey-wise-baseline-v1`).

## Cases

| Case ID                      | Category   | Expected status | What it covers                                                                                                                                                               |
| ---------------------------- | ---------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `newly-required-property`    | regression | `complete`      | Newly required `cart_id` and `currency` across two `checkout_submitted` call sites, a preexisting `amount` type failure, and `invoice_issued` with identical property names. |
| `incompatible-property-type` | regression | `complete`      | `signup_completed.user_id` changing from `string` to `number` at one call site, plus a preexisting missing `plan` at another call site.                                      |
| `persistent-failure-only`    | persistent | `complete`      | Unchanged `profile_updated` schema with a caller that already omitted `locale` before and after the revision (0 new failures, 1 persistent).                                 |
| `corrected-revision-clean`   | clean      | `complete`      | Corrected `checkout_submitted` revision keeping `currency` and added `cart_id` optional so both call sites stay clean.                                                       |
| `dynamic-values-unknown`     | unknown    | `inconclusive`  | Newly required `filter_count` with `hasDynamicProperties: true`, separated as unknown rather than clean.                                                                     |
| `incomplete-schema-unknown`  | unknown    | `inconclusive`  | Incomplete before/after schemas (`complete: false`) with an undeclared `filter_applied` call site, separated as unknown rather than clean.                                   |

Expected labels are authored directly from the fixture contracts and call sites,
independently of helper output.

## Run locally

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/analytics-callsite-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What the replay proves

The replay calls `compareAnalyticsEmissionRegressions` and matches observations
one to one by `(caseId, path, line, event, property, code)` (plus `reason` for
`inconclusive` diagnostics):

- **New failures (complete cases):** 4 true positives, 0 false positives, and
  0 misses — precision `4/4` (1) and recall `4/4` (1).
- **Persistent failures (complete cases):** 3 true positives, 0 false positives,
  and 0 misses — precision `3/3` (1) and recall `3/3` (1), verified never to leak
  into `newFailures` or inflate regression counts.
- **Unknown vs clean separation:** `dynamic-values-unknown` and
  `incomplete-schema-unknown` stay in the unknown (`inconclusive`) bucket and
  are never grouped with `corrected-revision-clean`.
- **Label perturbation check:** Changing one expected label's line number in
  `newly-required-property` turns the score into 2 true positives, 1 false
  positive, and 1 miss — precision `2/3` and recall `2/3` — proving the
  one-to-one scorer detects both extras and misses.
- **Event and location scoping:** `invoice_issued` (identical property names)
  and the preexisting `amount` failure do not appear in `newFailures`, while
  both `checkout_submitted` call sites (`src/checkout/express.ts:18` and
  `src/checkout/submit.ts:42`) are reported separately for `currency`.

## Scope and limits

This measures local helper behavior (`compareAnalyticsEmissionRegressions`) on
synthetic, pre-normalized call sites only. It does not measure source-code
extraction, the JourneyWise agent, live analytics traffic, real-world quality,
per-agent evaluation floors, or CI gates; those remain unchanged and open.
