# LocaleGuard ICU format style corpus v1

The six independently authored synthetic cases in
`fixtures/evaluation/icu-style-corpus-v1/corpus.json` score
`compareIcuFormatStyleParity` on normalized source and target messages that
retain argument names. Expected diagnostics are authored directly in the fixture
independently of the comparator.

Cases cover:

- `branch-currency-skeleton-changed`: a `select` message (`checkout.total`)
  where only the `cash` branch changes `amount` from `currency/USD` to
  `currency/EUR` while `card` keeps `::currency/USD` normalized to
  `currency/USD`.
- `repeated-arguments-swapped-order`: repeated `ratio` number arguments at the
  same branch path whose `percent` and `integer` skeletons swap order cleanly.
- `corrected-head-restores-formatting`: a corrected target restoring
  `currency/USD` in the `cash` branch alongside an unchanged `short` date
  format.
- `explicit-default-vs-unavailable-metadata`: an omitted `formatting` object
  (explicit default) contrasted with `formatting: { status: 'unavailable' }`,
  reported as `format-metadata-unavailable` rather than a default or style
  difference.
- `unsupported-syntax-not-clean`: an `unsupported` target message reported as
  `unsupported-syntax` rather than a clean comparison.
- `branch-time-style-changed`: a `plural` message (`delivery.eta`) where only
  the `other` branch changes `eta` from `short` to `medium`.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/icu-style-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite requires the exact six unique case IDs, asserts that serialized
results omit the fixture's `syntheticMessageBodies` strings, and matches full
diagnostics one to one by code, message ID, source and target locations,
argument name and kind, branch path, style/skeleton values, default flags, and
reason.

Precision (`TP / (TP + FP)`) and recall (`TP / (TP + misses)`) are scored
separately for style differences (`format-skeleton-changed`,
`format-style-changed`) and inconclusive diagnostics
(`format-metadata-unavailable`, `unsupported-syntax`, `syntax-unavailable`,
`unknown-message`):

- Style differences: 3 TP, 0 FP, 0 misses, precision `1`, recall `1`.
- Inconclusive diagnostics: 2 TP, 0 FP, 0 misses, precision `1`, recall `1`.
- Perturbing the expected branch path from `['payment', 'cash']` to
  `['payment', 'card']` yields 0 TP, 1 FP (extra), 1 miss, precision `0`, and
  recall `0`.
- A duplicated actual diagnostic cannot consume the same label twice (1 TP,
  1 FP, 0 misses, precision `0.5`, recall `1`).

This is a small synthetic regression corpus for the offline
`compareIcuFormatStyleParity` helper. It does not parse raw ICU strings, invoke
FormatJS, evaluate the LocaleGuard model or full specialist, measure real-world
locale conventions, or establish runtime behavior. External evaluation
datasets, release thresholds, and CI gates remain unchanged and separate work
for their owners.
