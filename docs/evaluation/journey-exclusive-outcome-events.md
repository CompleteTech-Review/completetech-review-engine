# Journey exclusive outcome events

`compareJourneyExclusiveOutcomeEvents` compares caller-normalized retained flow graphs and caller-declared exclusive event pairs. It reports a conflict only when a stable flow identity has a path in the new graph that emits both events in one attempt and no such path existed in the previous graph. The witness is shortest by transition count, with transitions sorted by state, action and destination for deterministic tie breaking.

An explicit `attemptBoundary` clears the remembered event before events on that transition are processed. Events on separate branches do not combine at a join. The traversal is bounded; incomplete inventories or flows, missing emission inventories, unknown conditions and a traversal limit produce `inconclusive` evidence. Findings carry `model_inferred` evidence and use only declared data; the comparator does not collect analytics or execute UI code.

Run the focused corpus with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/journey-exclusive-outcome-events.test.ts --maxWorkers=1
```
