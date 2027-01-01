# Cycle location corpus v1

`cycle-location-corpus-v1` is an offline synthetic attribution check for
`locateImportCycleSources`. Its independently labeled witness edges and source
coordinates are compared separately and one to one. Coordinate labels include
the witness edge, file, line, and optional column, so a correct cycle attributed
to the wrong source is both a false positive and a missed label.

The cases cover a new three-module cycle with two sites on one directed edge,
an unrelated reverse import record, a persistent cycle, an acyclic head, a
current inventory with a missing location, and an inventory revision mismatch.
Cycle witnesses remain scoreable in both missing-location and stale-inventory
cases. Missing and stale source attributions are listed as unavailable and are
excluded from the coordinate precision and recall denominator because there is
no valid coordinate to match.

Run the focused evaluation with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/import-cycle-source-locations.test.ts --maxWorkers=1
```

Measured result: witness-edge precision 9/9 (1.00), recall 9/9 (1.00); source
coordinate precision 7/7 (1.00), recall 7/7 (1.00). Three witness-edge
attributions are unavailable: one `no_matching_site` in
`current-inventory-missing-location` and two `stale_inventory` in
`mismatched-inventory-revision`. The altered-coordinate control scores 0/1
precision and 0/1 recall, demonstrating that edge detection alone cannot pass
source attribution.

These scores describe only this versioned synthetic corpus and offline helper.
They do not establish ArchGuard's per-agent floor, regression-gate enforcement,
external repository performance, or live evaluation results; those remain open
for the evaluation harness and project owner.
