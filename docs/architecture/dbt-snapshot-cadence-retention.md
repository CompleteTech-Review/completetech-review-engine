# dbt snapshot cadence retention

`reviewDbtSnapshotCadenceRetention` compares consecutive planned read gaps of enabled dbt snapshot nodes against supplied source tombstone lifetimes inside a caller-declared interval `[startMs, endMs]`. Nodes, schedules and policies are joined by exact `unique_id` and `sourceId`, so two snapshots sharing the same source are assessed independently.

Only retained snapshots that are enabled on both sides and declare `readsTombstones: true` are evaluated for expiry gaps; disabled nodes return `disabled` and snapshots without a declared tombstone dependency return `no-tombstone-dependency`. Every consecutive gap in a complete schedule is compared against the source's `lifetimeMs` using its explicit `expiryBoundary` (`exclusive` means `gapMs > lifetimeMs` expires; `inclusive` means `gapMs >= lifetimeMs` expires). Exposed gaps present in `after` that were not already exposed at the same `[previousReadMs, nextReadMs]` pair in `before` are reported in `newlyExposedGaps` with status `newly-exposed-gap`. Pre-existing exposed gaps report `existing-gap`, cleared gaps report `gap-resolved` and clean schedules report `no-gap`.

Missing schedules, incomplete schedules (`complete: false`), schedules missing either interval endpoint (`startMs` or `endMs`), unknown source links, changed source links, missing lifetime policies and unspecified lifetime or boundary semantics all produce `uncertain` with sorted `uncertaintyReasons`.

The helper operates offline on normalized inputs bounded to 1000 items per collection and emits only normalized IDs, timestamps, gaps, locations and statuses. Results carry `model_inferred` evidence and make no claims about actual data loss or runtime execution.
