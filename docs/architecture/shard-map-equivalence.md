# TestPilot whole report and shard map equivalence

`shard-map-equivalence.test.ts` compares the common changed-line attribution produced by `buildTestpilotLineMap` and `composeTestpilotReportShards`. Both maps are reduced to path, line, and caller-supplied test identity, then checked against a separately hand-labeled expected map. This keeps the oracle independent of either implementation's output.

The fixture uses two test identities with distinct execution identities. One execution is delivered as a whole LCOV report and as LCOV plus Cobertura shards; the other is split across LCOV shards. It includes overlapping tests, duplicate hit records, noncontiguous changed ranges, multiple files, and a changed file absent from all reports. A complete shard set must match the whole-report map for every covered changed line.

The missing-shard case intentionally retains coverage for every changed line in the received shard. The result still reports `complete: false` and names the missing shard, so line coverage does not imply complete execution evidence. Separate assertions reject stale repository-head bindings in whole reports, expected inventory entries, and received shards.

All identities, execution IDs, shard inventory, attribution, provenance, and bindings are caller supplied. These synthetic fixtures do not authenticate those values or claim that tests ran. The exercise is an offline semantic comparison only.
