# PipelineGuard reproduction attribution corpus v1

The fictional snapshots in
`fixtures/evaluation/pipeline-reproduction-corpus-v1/corpus.json` exercise the
existing `evaluatePipelineGuardEvidence` projection. Independently authored labels
cover test reproduction, stronger runtime reproduction, two fingerprints on one
head, unrelated and non-reproducing observations, an already stronger finding, an
incomplete snapshot, and clean revisions. Availability is checked separately from
finding promotions. Case IDs are required and promotion matches consume one label
at a time by case, fingerprint, and resulting evidence level.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/review exec vitest run test/pipeline-reproduction-corpus.test.ts --maxWorkers=1
```

The corpus currently scores 2 true positives, 0 extras, and 0 misses, for precision
1 and recall 1. A changed expected level is required to produce one extra and one
miss. A different finding head is rejected before scoring. Complete empty snapshots
are `none`; incomplete snapshots are `unknown` and do not promote findings. The
projection preserves an existing stronger evidence level.

This is a small deterministic attribution check over synthetic, locally supplied
snapshots. It runs no workflow or CI traffic, verifies no live provenance, does not
evaluate specialist judgments, and establishes no release threshold. Production
integration and any owner decision on a floor or regression gate remain open.
