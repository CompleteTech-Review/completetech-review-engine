# dbt snapshot source retarget

`reviewDbtSnapshotSourceRetargets` is an internal, offline comparison of caller-supplied normalized captures of classified dbt snapshots before and after a change. It reuses the exact resource `unique_id` identity rules and `DbtSnapshotDeletionSource` location shape from `dbt-snapshot-deletion-coverage.ts`, so identically named sources or snapshots in different packages remain distinct.

## Behavior

For each requested `classifiedSnapshotIds` entry (sorted deterministically):

- When both captures are complete, the snapshot survives in both captures, and each side exposes exactly one resolved direct upstream dependency (`model` or `source`), the helper compares their exact `unique_id` values and returns `beforeDependencyId`, `afterDependencyId`, both upstream summaries (`unique_id`, `resource_type`, optional `label`, and source location), and snapshot source locations.
- A different upstream `unique_id` (including same-name sources in different packages or a source-to-model change) yields `retargeted`.
- An unchanged upstream `unique_id` with a changed snapshot or upstream display `label` yields `label-renamed`.
- An unchanged upstream `unique_id` and labels with a changed upstream `metadataHash` yields `metadata-changed`.
- An unchanged upstream `unique_id`, labels, and metadata hash yields `unchanged`.
- A snapshot present in `before` and absent from a complete `after` capture yields `removed-snapshot`; absent from `before` yields `not-in-before`.

## Conservative handling

The helper never guesses when inputs are uncertain:

- Duplicate snapshot records, duplicate upstream records for a referenced ID, or duplicate dependency IDs yield `duplicate-identity`.
- Incomplete captures (`complete: false` or omitted `dependsOnNodes`) yield `incomplete-capture`.
- Zero or multiple direct upstream dependencies yield `ambiguous-inputs`.
- A direct dependency missing from the capture's `upstreams` yields `unresolved-upstream` with sorted `unresolvedNodeIds`.

Inputs are bounded to 1,000 classified snapshot IDs, 1,000 snapshots/upstreams per capture, 1,000 direct dependencies per snapshot, 512-character resource IDs, and 256-character source paths and optional text fields. All assessments and source locations are sorted deterministically.

## Limits

Every result is `model_inferred`: it describes only supplied normalized lineage metadata and **cannot prove historical data loss**. It does not access a database or warehouse, parse SQL, run dbt, evaluate retention or governance policy, or claim CI evidence.
