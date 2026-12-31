# Projected token costs for retries

`estimateTokenRetryCostExposure({ rates, attempts }, provenance)` compares success
on the first attempt with stopping after each successive retry. The caller supplies
one ordered sequence of projections. Its length is the maximum number of attempts,
including the first. A single attempt produces an empty `retryPrefixes` array.

Each attempt supplies `model`, `revision`, `input` and `output`. Counts cover
that attempt alone. Include any repeated prompt, changed context or partial output
in the appropriate attempt. The same revision can recur with different counts,
and a fallback can change the model, revision or both.

## Reading the comparison

The report gives the baseline in `firstAttempt.cost`. Each entry in
`retryPrefixes` gives the latest attempt's own `attempt.cost`, the extra cost
of attempts 2 through that attempt in `incremental.totals`, and the cost
including the first attempt in `cumulative.totals`. Read each row independently.
Adding rows together would count earlier attempts more than once.

For example, suppose the primary model costs 2 input and 3 output minor units
per 10 tokens. A fallback costs 1 input and 3 output minor units per 6 tokens.
Both use USD. All amounts below are projected fractions of a cent.

| Stop after | Model    | Input tokens | Output tokens | This attempt | Extra over first success | All attempts so far |
| ---------- | -------- | -----------: | ------------: | -----------: | -----------------------: | ------------------: |
| 1          | Primary  |            2 |             1 |         7/10 |                        0 |                7/10 |
| 2          | Primary  |            1 |             0 |          1/5 |                      1/5 |                9/10 |
| 3          | Fallback |            1 |             1 |          2/3 |                    13/15 |               47/30 |

Each attempt is a separate projection from zero through the
[token estimator](token-cost-estimate.md) and [exact totals helper](token-estimate-totals.md).
The price is `(input × inputMinor + output × outputMinor) / tokensPerRate`.
Amounts carry a `currency` and a reduced `minor` fraction with decimal string
`numerator` and `denominator`. Totals are sorted by currency and never converted
or rounded. A priced zero is `0/1`.

## Missing prices and limits

A nonzero attempt without an exact model and revision price has `cost: null`
and a `missing-price` diagnostic with its one-based attempt number. The report
and every affected subtotal have `coverage: 'partial'`. Those totals contain
only priced contributions. For example, if only the first price is missing,
retry-only totals remain complete while cumulative totals are partial.
An unpriced attempt with both counts zero has no currency amount and needs
no diagnostic.

Supply 1–1,000 attempts and at most 1,000 unique model/revision prices.
The estimator validates all rates, including unused ones. Counts and rate
fields use canonical unsigned decimal strings of at most 30 digits with a
positive token denominator. The same bounded ASCII identifiers and uppercase
three-letter currency codes apply as in the estimator. Sparse arrays, malformed
fields and duplicate prices throw `invalid normalized input`. A common denominator
or numerator exceeding 512 digits before reduction throws `arithmetic limit exceeded`.

## Scope

This internal offline helper preserves caller-supplied repository and revision
provenance separately. Callers must verify the snapshot, sequence, and applicable
prices. The evidence ceiling is `static_tool`. Projections establish neither
measured usage nor execution of a retry, test, drill or load test.

The helper cannot infer success probabilities, branch between retry paths,
model unbounded retries or apply separate cache, discount or tier pricing.
It does not select models, count tokens, retrieve prices, set budgets or post
charges. It has no sandbox, proxy, provider, CI or billing integration.
