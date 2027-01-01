# Journey analytics missing event pairs

This offline comparator replays complete, caller-normalized journey flows using caller-declared start/finish event pairs. It reports a regression when a pair that was balanced in the previous flow remains outstanding at a head success or cancellation terminal. Event emissions on each transition are processed in their recorded array order; a finish before a start has no effect, and a later start after a finish opens the pair again. The contract represents at most one outstanding instance per pair. A repeated start while one is open is reported as uncertain. Cancellation terminals can list explicit pair exemptions.

The replay searches the finite product of flow states and outstanding-pair bitsets, bounded to 16 declared pairs, 5,000 transitions per flow, 20,000 transitions total, 500 flows, 500 terminals per flow and 100 emissions per transition. A breadth-first traversal returns a stable shortest witness. Incomplete inventories or flows and missing event emissions are uncertain and excluded from scoring. Results and diagnostics use `model_inferred`; this module makes no claim that analytics data or live services were queried.

## Local fixture and scoring

The versioned synthetic fixture is `fixtures/evaluation/journey-analytics-missing-pairs-v1/corpus.json`. The focused test replays each case against its independently stored expected witness and scores exact witness identity one-to-one. Clean and defect cases are scored; unknown cases are reported separately.

Run from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/journey-analytics-missing-pairs.test.ts --maxWorkers=1
```

The local fixture has one true positive, no false positives and no misses (precision 1.00, recall 1.00); one incomplete-emission case is unknown and excluded. These synthetic results do not set an external evaluation floor. External evaluation, release floors and runtime exports remain outside this change.
