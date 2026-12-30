# Dispatch Wave Corpus v1

Versioned synthetic fixture corpus replayed offline through
`compareLoopQuerySerialization` in
`packages/evidence/test/dispatch-wave-corpus.test.ts`. No benchmarks, network
calls or database connections are used.

## How labels are authored

Every case in `corpus.json` is written with fictional code paths and
identities. Expected diagnostics and both `before.dispatchWaves` and
`after.dispatchWaves` values are calculated by hand from `workItemCount` and
`concurrencyLimit` without calling or copying the implementation:

- **`lower-ceiling-unchanged-waves`** (determinate negative): 10 items at limit
  6 take 2 waves (`6 + 4`); at limit 5 they still take 2 waves (`5 + 5`).
- **`one-item-boundary-adds-wave`** (determinate positive): 9 items at limit 5
  take 2 waves (`5 + 4`); at limit 4 one leftover item spills into a 3rd wave
  (`4 + 4 + 1`).
- **`complete-serialization`** (determinate positive): 8 items for
  `queryLineItems` go from limit 4 (`4 + 4 = 2` waves) to limit 1 (`8` waves).
  An unaffected sibling site (`auditTotal`, limit `4 -> 4`) is present and
  excluded from expected findings.
- **`moved-code-same-identity`** (determinate positive): 7 items for
  `fetchMetrics` move from `src/reports/legacy-builder.ts:14` (limit 4:
  `4 + 3 = 2` waves) to `src/reports/v2/builder.ts:67` (limit 2:
  `2 + 2 + 2 + 1 = 4` waves) with the same `functionIdentity` and
  `siteIdentity`.
- **`same-name-distinct-identities`** (determinate negative): two `loadRecords`
  sites share `siteIdentity` and `functionName` but have distinct
  `functionIdentity` values (`fn-profile-alpha` vs `fn-profile-beta`), so they
  must not be paired.
- **`single-dispatch-control`** (determinate negative): a `single`-multiplicity
  site drops from limit 5 to 1 alongside an unchanged repeated sibling
  (`refreshClaims`, limit `5 -> 5`). Neither produces a finding.
- **`unknown-after-limit`** (unknown / inconclusive): repeated site with
  `concurrencyLimit: null` in the `after` snapshot.
- **`unknown-before-limit`** (unknown / inconclusive): repeated site with
  `concurrencyLimit: null` in the `before` snapshot.

## Scoring

- Only affected sites listed in `expectedDiagnostics` contribute to scoring on
  determinate cases.
- Precision and recall are computed from exact diagnostic labels (case ID,
  function identity, site identity, function name, before/after file, line,
  concurrency limit, dispatch waves, and `evidenceLevel: "model_inferred"`).
- Determinate counts: 3 true positives, 0 false positives, 0 misses
  (precision `1`, recall `1`).
- Unknown/inconclusive cases (2) are reported separately and excluded from
  precision/recall denominators.
- All findings carry `evidenceLevel: "model_inferred"`. Calculated wave counts
  do not measure runtime latency or load.

## Local Vitest command

Run only this test file with a single worker from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/dispatch-wave-corpus.test.ts
```
