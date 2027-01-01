# Sharded coverage completion corpus

`sharded-coverage-completion-corpus-v1` is a versioned synthetic replay for
`composeTestpilotReportShards` in `@ctr/evidence`. It replays successive
receipt of per-test LCOV and Cobertura XML shards against a fixed expected
inventory without network access, live CI runs, or treating line coverage as a
passing test result.

## Scenario and labels

The corpus defines two tests (`test-alpha` and `test-beta`), each expected to
deliver two shards (`shard-1` and `shard-2`), across three changed files:

- `src/checkout.ts` (lines 10–15): `alpha-1` (LCOV) records misses on lines
  10–15; `alpha-2` (Cobertura XML) covers lines 10–12; `beta-1` (LCOV) misses
  lines 10–12 and covers lines 13–15.
- `src/uninstrumented.ts` (lines 1–4): present in LCOV reports with zero
  instrumented line records, so it stays `reported: true` with
  `notInstrumented: [{ start: 1, end: 4 }]`.
- `src/absent.ts` (lines 20–22): omitted from every shard, so it stays
  `reported: false` with empty `uncovered` and `notInstrumented` ranges.

Even after prefix 3 (`alpha-1`, `alpha-2`, `beta-1`) records hits for all six
changed lines of `src/checkout.ts`, `test-beta/shard-2` remains undelivered.
The aggregate map therefore remains `complete: false` and keeps that missing
shard identity explicit. Replaying two alternative arrival orders and duplicate
identical deliveries yields the same final map.

## Local scoring

`packages/evidence/test/sharded-coverage-completion-corpus.test.ts` compares 11
independently hand-labeled complete identities one to one across the four
prefixes (aggregate completeness, covered ranges, and reported per-test file
statuses on `src/checkout.ts`). Its local result is 11 true positives, 0 false
positives and 0 false negatives: precision `1.00`, recall `1.00`.

Three unavailable cases are counted separately and excluded from both
denominators:

- 1 wholly absent file (`src/absent.ts`)
- 1 present file without instrumentation (`src/uninstrumented.ts`)
- 1 missing final shard (`test-beta` / `exec-beta-1` / `shard-2`)

Corrupting one covered-range label produces 10 true positives, 1 false positive
and 1 false negative, confirming the scorer detects both a miss and an extra.

## Command and limits

Run the replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/sharded-coverage-completion-corpus.test.ts --maxWorkers=1
```

These metrics describe only this fixed synthetic corpus. They do not measure
real pull requests, live TestPilot execution, external
`completetech-review-evals` cases, or a per-agent evaluation floor (#433).
Production code, external evaluations, and quality floors remain unchanged.
