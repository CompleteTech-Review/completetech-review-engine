# PipelineGuard two-head page-loss corpus v1

`fixtures/evaluation/pipeline-two-head-page-loss-v1/corpus.json` defines one
synthetic pair of repository heads and four workflow identities: one retained,
one added, one removed, and one never observed. Each head is supplied by its own
scripted reader to `readPipelineRunHistoryPages`; both resulting projections are
passed directly to `comparePipelineWorkflowCoverageDelta`.

Each history has two pages. The only before and after witnesses for
`retained.yml` are on the final pages. Those pages also carry attempt 2 for
`removed.yml`, after its attempt 1 appeared on page 1. The test independently
truncates the before reader and after reader, then restores both, checking the
exact lost, new, retained, and missing identities and `historyComplete` for all
four combinations. A workflow with no witness on either head remains missing;
an observed workflow is called lost only when both page sequences are complete.

The complete/complete comparison scores the one labeled loss with 1 true
positive, 0 false positives, and 0 misses (precision 1.00, recall 1.00). Loss
detection is withheld in the other three comparisons and counted separately;
those observations do not enter the complete-history score. A deliberately
wrong workflow ID yields 0 true positives, 1 false positive, and 1 miss.

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/pipeline-two-head-page-loss.test.ts --maxWorkers=1
```

This offline synthetic replay tests only page-history completeness and workflow
coverage comparison. It does not call GitHub, exercise production readers,
infer workflow deletion, estimate real-world accuracy, or establish a PipelineGuard
evaluation floor.
