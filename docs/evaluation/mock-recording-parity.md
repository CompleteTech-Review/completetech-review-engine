# Mock review and recorded replay parity

`packages/evaluation/test/mock-recording-parity.test.ts` checks that scoring a
synthetic review immediately and replaying that same review from a recorded
reference produce identical quality results. It loads both checked-in smoke
corpora (`behavioral-v1` and `markdown-v1`), runs each case through
`runMockReview` and `composeConsolidatedReview`, builds recorded-reference
inputs with `evaluationDocumentDigest`, and compares per-case matches
(`truePositives`), extras (`falsePositives`), and misses (`falseNegatives`)
between `scoreEvaluationCase` and `replayRecordedEvaluation`.

Combined quality counts are then reconciled with `runEngineSmoke` under a
controlled clock. Existing mock misses stay visible in the false-negative
counts (`falseNegatives: 2`, `truePositives: 0` across the two smoke cases).

The test also checks replay guards:

- Reversing record order across the combined two-case smoke corpus produces the
  same per-case results and aggregate metrics, so ordering is harmless.
- Cross-wiring corpus bindings (swapping records between `behavioral-v1` and
  `markdown-v1`, or substituting a foreign `corpusDigest`) is rejected.
- Omitting the last case from either single-case corpus or from the combined
  two-case corpus is rejected.

## Focused command

Run only this test file with a single worker from the repository root after
dependencies are installed:

```sh
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/mock-recording-parity.test.ts
```

## Quality parity vs. timing

Quality parity compares deterministic, content-addressed scoring outputs
(matches, extras, misses, blocking counts, clean/false-block flags, inline
comment counts, and mock token counts) independent of execution timing or
record order. Timing is separate: `runEngineSmoke` measures wall-clock duration
against an explicit budget, while the parity test injects a controlled clock
(`() => 10`) and a fixed per-case `elapsedMs` (`0`) so quality comparisons do
not depend on machine speed. Passing this test makes no claim about hosted CI
latency or production time budgets.

CI thresholds, storage, and live execution are unchanged.
