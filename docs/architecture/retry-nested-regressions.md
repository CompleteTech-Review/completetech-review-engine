# Nested retry amplification regressions

`compareRetryNestedRegressions` compares nested retry amplification across
revisions for ResilienceGuard by reusing `checkNestedRetryAmplification` on
explicitly paired operations with the same caller-declared `totalAttemptBudget`.

## Scope and independence

- This helper evaluates **compounded attempt counts** across explicitly paired
  nested retry chains. It is independent of elapsed-time envelope regressions
  (`retry-deadline-regressions.ts` / `retry-time-envelope.ts`).
- It is offline, internal to `@ctr/evidence`, and does not modify package barrel
  exports, run external tools, inspect source files, or mutate inputs.
- All outputs carry `evidenceLevel: 'static_tool'` and
  `checkerVersion: RETRY_NESTED_REGRESSIONS_VERSION`.

## Input contract and redaction

- Caller supplies at most 1,000 explicitly paired operations (`pairs`).
- Sparse arrays, duplicate `operationId` values, invalid identifiers, invalid
  budgets, and malformed layer shapes throw `invalid normalized input`.
- Extra fields on pairs, chains, layers, policies, and sources are stripped
  before delegating to the single-chain assessor so unrelated input details are
  never echoed in diagnostics.
- Mismatched operation IDs (`operation-mismatch`) and differing total attempt
  budgets (`budget-mismatch`) are not assessed and return
  `classification: 'indeterminate'` with `base: null` and `head: null`.

## Classifications and exact arithmetic

For matched pairs with equal budgets, each revision is assessed with
`checkNestedRetryAmplification` and classified as:

| Base status        | Head status        | Classification          |
| ------------------ | ------------------ | ----------------------- |
| `within-budget`    | `potential-excess` | `newly-excessive`       |
| `potential-excess` | `potential-excess` | `persistent-excess`     |
| `potential-excess` | `within-budget`    | `recovered`             |
| `within-budget`    | `within-budget`    | `within-budget`         |
| `within-budget`    | `indeterminate`    | `transition-to-unknown` |
| `potential-excess` | `indeterminate`    | `transition-to-unknown` |
| `indeterminate`    | `within-budget`    | `indeterminate`         |
| `indeterminate`    | `potential-excess` | `indeterminate`         |
| `indeterminate`    | `indeterminate`    | `indeterminate`         |

Uncertainty is always kept separate from recovery: a transition from
`potential-excess` to `indeterminate` (such as an unconfirmed retry scope on a
non-final layer) is classified as `transition-to-unknown`, and an
`indeterminate` base paired with a `within-budget` head is classified as
`indeterminate` with `reason: 'unconfirmed-base'`.

When both revisions yield finite `maxPossibleAttempts`, comparisons and deltas
(`attemptProductDelta`) use `BigInt` arithmetic without IEEE 754 rounding. Full
layer provenance from both `base` and `head` assessor results is preserved, and
comparisons are sorted deterministically by `operationId`.
