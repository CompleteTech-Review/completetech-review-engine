# TestPilot confidence reconciliation replay

`fixtures/evaluation/testpilot-confidence-reconciliation-v1/corpus.json` is a hand-labeled synthetic replay of the joint coverage and shard confidence reports. The offline test at `packages/evidence/test/testpilot-confidence-reconciliation.test.ts` sends the same changed files, expected shard inventory, and per-test shards through both modules.

The two-file corpus includes overlapping contributors, adjacent lines whose contributor sets differ, one test with a missing final shard, repeated identical delivery, zero-hit and uninstrumented changed lines, and a late Cobertura shard that completes the missing test without adding hits. The test expands compact ranges to `(path, line)` identities and checks complete and partial test contributors against the labels and against each other. It scores complete-support line precision and recall as 1.0, and changes a contributor label while holding line and contributor totals fixed to prove exact identity comparisons detect swaps.

Run the focused offline replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/testpilot-confidence-reconciliation.test.ts --maxWorkers=1
```

The late shard promotes existing hits to complete support while covered-line totals remain unchanged. Uncovered and uninstrumented lines remain outside both coverage reports. The confidence result retains its existing `model_inferred` evidence level. This synthetic replay evaluates these module outputs only; it does not establish an agent floor, run tests represented by the fixture, or establish production routing behavior.
