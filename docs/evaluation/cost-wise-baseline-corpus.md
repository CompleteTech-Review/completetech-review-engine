# CostWise deterministic baseline corpus v1

This synthetic, independently labeled corpus measures `estimateTokenCosts` using
hand-calculated fictional rates and token usage changes in
`fixtures/evaluation/cost-wise-baseline-v1/corpus.json`. It contains no provider
quotes, billing decisions, production data or floating-point approximations. Case IDs
and literal expected labels belong to version 1; use a new version for incompatible
changes. The estimator already supported these calculations before this corpus was
added.

## Cases

- `mixed-growth-and-reduction`: `synth-alpha` at `rev-1` (`USD`, denominator `1000`)
  grows input tokens by `150` (`minorNumerator: "450"`) and reduces output tokens by
  `70` (`minorNumerator: "770"`).
- `corrected-projection`: clean head for `synth-alpha` at `rev-1` with identical
  before and after counts, yielding zero added and reduced numerators.
- `revision-switch-unpriced`: rate exists only for `synth-beta` at `rev-1`, while
  usage changes at `rev-2`, emitting `missing-price` with no estimate.
- `unchanged-usage-unpriced`: clean head for `synth-gamma` at `rev-1` with no rate
  and no token delta, emitting neither an estimate nor a diagnostic.
- `multi-currency-and-missing`: two priced models in distinct currencies and
  denominators (`USD`/`1000` and `GBP`/`250`) alongside an unpriced `synth-zeta`
  output increase at `rev-3`.
- `zero-priced-vs-missing`: explicit zero rate for `synth-free` produces an estimate
  with `minorNumerator: "0"`, while unpriced `synth-unpriced` emits `missing-price`
  instead of zero.
- `large-exact-integer`: `synth-huge` (`JPY`, denominator `3`) adds
  `9007199254740993` input tokens (`minorNumerator: "18014398509481986"`) and reduces
  `3` output tokens (`minorNumerator: "15"`), exceeding safe IEEE-754 integers.

## Run locally

Run from the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/cost-wise-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and measured counts

The test calls `estimateTokenCosts` for each case, rejects empty, duplicate or
missing case IDs, and matches labels one to one per case as multisets. Estimate
keys include exact model, revision, currency, denominator and both `added` and
`reduced` token counts and minor-unit numerators. Cost increases (estimates with
`added.minorNumerator > 0`) and `missing-price` diagnostics (exact code, model and
revision) are scored independently. Unmatched actual entries are reported as
`extras`, unmatched labels as `misses`, precision as `TP/(TP+extras)` and recall as
`TP/(TP+misses)`.

Measured counts on the current corpus:

- Estimates: TP `6`, extras `0`, misses `0`, precision `1`, recall `1`.
- Cost increases: TP `4`, extras `0`, misses `0`, precision `1`, recall `1`.
- Missing prices: TP `3`, extras `0`, misses `0`, precision `1`, recall `1`.

Separate checks verify that removing a case fails validation, altering any estimate
field (`currency`, `denominator`, `added.minorNumerator`, `reduced.minorNumerator`,
`revision`, `model`) or missing-price revision creates both an extra and a miss, and
duplicate observations are counted as extras.

## Limits

This corpus measures only the offline deterministic arithmetic helper on seven
synthetic cases. It does not validate provider pricing feeds, currency conversion,
billing policies, Infracost output, specialist prompts, the full CostWise review
pipeline or live services. It is not a representative quality estimate, a per-agent
evaluation floor or a production regression gate. The companion evaluation
repository (`completetech-review-evals`), the replay harness, ADR quality targets
and owner-approved regression gates remain open.
