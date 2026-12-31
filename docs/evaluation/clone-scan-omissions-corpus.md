# Clone scan omissions corpus v1

`fixtures/evaluation/clone-scan-omissions-corpus-v1/corpus.json` is the sole versioned input for this replay. It contains independently authored omission labels and expected projections for fictional changed files, jscpd pair observations, and caller-attested inventories. The test calls `projectCloneReportFileCoverage` directly; it does not run jscpd or an external evaluation.

Run the focused replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-scan-omissions-corpus.test.ts --maxWorkers=1
```

The five exact cases cover a partial inventory with two omitted changed paths, a complete empty scan, a complete scan with normalized reversed duplicate pairs, an absent inventory, and a mismatched-revision rejected control. They also exercise a changed-to-unchanged pair and separately compare exact `filesWithClones`, `filesWithoutClones`, `omittedFiles`, and normalized pair inventories. Reversing changed-file, inventory, and pair order produces the same projection. Expected omission labels are stored separately from expected projections; omission observations match labels one to one by case and path, and a deliberately wrong label produces no matches.

On the three complete, accepted cases, local omission scoring is 2 true positives, 0 false positives, and 0 misses: precision is 2 / (2 + 0) = 1 and recall is 2 / (2 + 0) = 1. The two complete cases with no omissions are clean. The absent-inventory case is inconclusive and excluded from scoring; the mismatched-revision control is rejected and excluded. The wrong-label check yields 0 true positives, 2 false positives, and 2 misses (precision and recall 0).

This is a local synthetic replay of the offline projection only. It does not measure jscpd execution, live inventory completeness, external evaluation performance, CI gates, or a production quality floor. No production code, external evaluation, quality floor, or CI gate is changed.
