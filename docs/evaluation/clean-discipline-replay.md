# Clean M1 discipline replay check

`clean-discipline-replay.test.ts` builds seven synthetic, clean cases from the M1 fixture inventory: one each for ThreatSentinel, SupplyShield, PipelineGuard, TestPilot and ShipReady, plus an advisory false positive assigned to SupplyShield and a policy-blocking false positive assigned to PipelineGuard. The assignments are declared alongside the inventory and passed independently to the metrics helper; replay output does not supply or infer discipline labels.

The test executes `runMockReview`, validates each output through `replayRecordedEvaluation`, wraps completed results in a locally constructed receipt, and sends the receipt to `disciplineReceipts`. The hand-counted expected rows are PipelineGuard 2 clean / 1 false block, SupplyShield 2 / 0, and one clean / 0 false blocks for each other discipline. It also asserts advisory-versus-blocking behavior, exact replay deduplication, and that a failed receipt is reported separately without adding metric rows.

Focused command: `pnpm --filter @ctr/evaluation exec vitest run test/clean-discipline-replay.test.ts`.

This is offline synthetic mock evidence for the receipt path only. It does not measure supported M1 agents, establish production false-block rates, validate a representative corpus, or set a quality floor.
