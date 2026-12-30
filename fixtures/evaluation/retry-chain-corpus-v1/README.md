# Retry-chain amplification corpus v1

This synthetic, versioned corpus exercises `checkNestedRetryAmplification` on
normalized nested retry chains without any timed execution, backoff sleeps, or
runtime fault injection. Expected labels live in `expected.json`, separate from
the normalized fixture inputs in `corpus.json`.

## Cases

- `seeded-three-layer-excess` (`potential-excess`, scored): three layers whose
  individual limits (3, 5, 2) each fit within the budget (12), crossing at layer
  index 1 (cumulative product 15) with full product `30`.
- `seeded-late-crossing-excess` (`potential-excess`, scored): three layers (2, 3,
  2) against budget 10, crossing at the final layer index 2 with exact product
  `12`.
- `seeded-big-integer-excess` (`potential-excess`, scored): three layers using
  `Number.MAX_SAFE_INTEGER` twice and `2`, verifying overflow-safe exact decimal
  products (`81129638414606663681390495662081` at first crossing index 1 and
  `162259276829213327362780991324162` overall).
- `corrected-three-layer-budget` (`within-budget`, scored): revision `rev2` of
  `seeded-three-layer-excess` reducing the middle layer from 5 to 2 so the
  cumulative product equals the budget (`12`).
- `clean-exact-equality` (`within-budget`, scored): independent chain (3, 3, 2)
  matching budget `18` exactly.
- `clean-single-attempt-middle` (`within-budget`, scored): independent chain
  with a single-attempt middle layer (3, 1, 2) matching budget `6`.
- `clean-well-under-budget` (`within-budget`, scored): independent two-layer
  chain (2, 2) well under budget `12` with product `4`.
- `indeterminate-unconfirmed-nesting` (`indeterminate`, unscored): non-final
  layer sets `retriesWholeNextOperation: false`.
- `indeterminate-mixed-identity` (`indeterminate`, unscored): layers mix
  different repositories and revisions (`sample-service@rev1` vs
  `other-service@rev9`).

## Replay

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/retry-chain-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test validates that `corpus.json` and `expected.json` share version `1` and
have no missing or repeated case IDs. It runs `checkNestedRetryAmplification` on
every case, asserts `evidenceLevel: 'static_tool'` and the checker version,
verifies first-crossing indices, exact decimal products, and ordered source
attribution, and checks that `potential-excess` messages never claim excess
attempts occurred at runtime.

Scoring matches exact case predictions once each, separating `potential-excess`
positives, `within-budget` clean cases, and `indeterminate` unscored cases. It
reports precision (`TP / (TP + FP)`), recall (`TP / (TP + FN)`), and the count
of unscored cases. The test also proves that missing or repeated case IDs are
rejected, duplicate predictions cannot inflate true positives, and a deliberately
wrong label produces a false positive and a miss.

The current corpus yields 3 true positives, 0 false positives, 0 false
negatives, 4 true negatives, 2 unscored cases, precision `1`, and recall `1`.

## Limitations

These local results measure only the offline deterministic helper on synthetic
normalized records. They do not exercise source extraction, backoff timing, live
LLM specialists, or the full review pipeline, and they do not establish an
approved per-agent quality floor or change the external evaluation gate. The
companion evaluation repository, live pipeline replay, and owner decisions on
thresholds and regression gates remain open.
