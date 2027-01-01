# Query batch wave composition corpus v1

Version 1 lives in [`fixtures/evaluation/query-batch-wave-composition-v1/corpus.json`](../../fixtures/evaluation/query-batch-wave-composition-v1/corpus.json). Its six synthetic cases compose `compareLoopQueryPayloadBatches` into `assessLoopQueryPoolWaves` using explicit ordered `itemSizesBytes`, stable `functionIdentity`/`siteIdentity` pairs (with moved line numbers across revisions), and a competing site.

Each case independently labels payload request count increases and minimum dispatch wave increases from small hand-computed schedules:

- **Ordered payload packing (`[60, 60, 30, 30]`, `maxItems: 10`, `requestOverheadBytes: 10`)**:
  - Before (`maxPayloadBytes: 130`): `[60, 60]` (130 bytes), `[30, 30]` (70 bytes) → **2 requests**.
  - After (`maxPayloadBytes: 110`): `[60]` (70 bytes), `[60, 30]` (100 bytes), `[30]` (40 bytes) → **3 requests** (`+1`).
- **Paired wave cases (same `+1` request change)**:
  - `shared-pool-spare-capacity-absorbs-extra-request`: competitor uses `1` call on shared `pool-primary` (capacity `4`). Total calls go `3 → 4`, staying at **1 wave** (`minimumWavesIncreased: false`).
  - `shared-pool-crosses-wave-boundary`: competitor uses `2` calls on shared `pool-primary` (capacity `4`). Total calls go `4 → 5`, crossing from **1 → 2 waves** (`minimumWavesIncreased: true`, `contentionWaves: 0 → 1`).
  - `separate-pool-isolates-extra-request`: same competitor call count (`2`), moved to `pool-secondary` (capacity `4`). Both pools stay at **1 wave** (`minimumWavesIncreased: false`).
- **Oversized item case**:
  - `item-exceeds-empty-request`: `[30, 105]` with `requestOverheadBytes: 10` fits when `maxPayloadBytes: 120` (empty capacity `110`) but emits `item-exceeds-empty-request` when `maxPayloadBytes: 110` (empty capacity `100`, item index `1`). No request count is available to pass into the wave estimator.
- **Inconclusive cases (kept separate from denominators)**:
  - `inconclusive-unknown-item-sizes`: `itemSizesBytes: null` yields payload `inconclusive`; wave estimation is not run.
  - `inconclusive-unknown-pool-membership`: payload packing completes (`2 → 3`), while wave estimation returns `inconclusive` because the competitor has `pool: null`.

All outputs preserve `evidenceLevel: "model_inferred"`.

Run the local replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/query-batch-wave-composition.test.ts
```

Local classification scores:

- Payload request-count increases (`5` complete cases; `1` inconclusive excluded): `TP = 4`, `FP = 0`, `FN = 0`, `TN = 1` → precision `4/4 = 1.00`, recall `4/4 = 1.00`.
- Minimum dispatch wave increases (`3` complete cases; `3` unavailable or inconclusive excluded): `TP = 1`, `FP = 0`, `FN = 0`, `TN = 2` → precision `1/1 = 1.00`, recall `1/1 = 1.00`.
- Scorer sanity check: flipping `shared-pool-spare-capacity-absorbs-extra-request` to a deliberately wrong wave label (`true`) yields `TP = 1`, `FP = 0`, `FN = 1`, `TN = 1` (precision `1.00`, recall `0.50`).

These are local synthetic classification results for explicit ordered inputs and analytical ceiling-division wave lower bounds. They make no database latency claims and do not change external evaluations, production thresholds, quality floors, CI gates, or agent behavior.
