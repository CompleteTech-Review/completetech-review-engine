# Offline Helm selector alignment corpus v1

The six fictional before/after chart revisions in
`fixtures/evaluation/helm-selector-alignment-corpus-v1/corpus.json` replay
`projectHelmRenderInventory` and `compareHelmSelectorRegressions`. The cases cover
an introduced selector-key mismatch, equal workload names in separate namespaces,
a pre-existing mismatch that must not be relabeled, coordinated selector and
pod-template updates, a repaired workload, unsupported selector expressions,
missing observation data, and an incomplete render. Expected diagnostics are
stored in the fixture and matched one to one against complete outputs.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/helm-selector-alignment-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test enforces the exact six unique case IDs and matches full diagnostic
identity, selector key, template path, document index, and evidence level. Across
complete regression comparisons, the current local count is one true positive,
zero extras, and zero misses (precision 1, recall 1). Two unassessed observations
are counted separately: one unsupported expression and one missing render
observation. One incomplete render is separately counted as unavailable and is
excluded from regression rates. A mutation that changes the expected namespace
produces one extra and one miss, demonstrating that identity errors do not pass
scoring.

These are local counts for synthetic inputs and the comparators' documented
subsets. They do not establish behavior for live charts, model quality, a
specialist evaluation floor, an external evaluation result, or a release gate.
