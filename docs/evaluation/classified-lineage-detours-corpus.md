# Classified lineage detours v1

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/classified-lineage-detours-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The fictional [corpus](../../fixtures/evaluation/classified-lineage-detours-corpus-v1/corpus.json)
adds one dependency from `model.ember.rollup` to `model.ember.fork`. Both sources
remain reachable through their masks. Independent enumeration of simple paths
finds three detours to `source.ember.raw.orders`. The five-edge route through
`archive` loses on distance. Of the two four-edge routes, `bins` precedes
`zones` lexicographically, even when dependency order is reversed.

Removing the fork edge restores coverage. Shortening an existing bypass and
adding a second acceptable intermediate also produce clean results. A direct
edge to `source.frost.raw.orders` triggers a second positive for the Ember model.
The separate `model.frost.rollup` branch stays clean throughout.

Across five scored revisions, `projectDbtClassifiedLineageBypass` produced **2
matches, 0 extras and 0 misses**. Precision and recall were both **2/2 (1.00)**.
Each match consumes one label for the case, full model and source IDs, ordered
path, acceptable intermediates and evidence level. Changing only the seeded
label's source package yielded one extra and one miss (both metrics 0/1).
Duplicating the observation yielded one match and one extra.

An unresolved head reference and an incomplete classification are checked
separately for diagnostics and excluded from scoring. These local
`model_inferred` results measure only the supplied graphs. They establish
neither actual data movement nor a DataSteward quality floor. The external
corpus and release gates are unchanged.
