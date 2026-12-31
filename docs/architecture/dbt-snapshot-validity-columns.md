# dbt snapshot validity column changes

`reviewDbtSnapshotValidityColumns` compares caller-normalized snapshot metadata
between two revisions. Snapshots are paired only by dbt `unique_id`, so identical
names in separate packages remain independent. The supplied validity start and end
names are the effective output names after dbt defaults and explicit aliases have
been resolved by the caller.

Caller-declared downstream column references join to snapshots by `snapshot_id` and
to retained consumers by model `unique_id`. When a name changes, a retained model
still declaring the removed name is reported as a stale consumer. A renamed output
whose prior consumers now declare replacement names is `renamed-migrated`; a
snapshot with no prior consumers is reported as `renamed-no-consumers`. Unchanged
effective names remain `unchanged`.

The caller must declare whether snapshot inventories, lineage identities, and
column-reference inventories are complete. Missing snapshot or column information
is `incomplete-columns`; incomplete lineage is `incomplete-lineage`. These flags
describe the supplied normalized inputs and are not inferred from absence in an
incomplete inventory. Inputs are bounded to 5,000 snapshots or references per
revision, dbt IDs to 512 characters, and column names to 256 characters.

Every assessment is `model_inferred`. This helper does not parse dbt projects, run
dbt, inspect SQL, query data, prove that a consumer compiles, or establish runtime
execution. It emits no SQL or row data and is an internal evidence utility. The
caller remains responsible for normalization, effective alias resolution, lineage
completeness, and the accuracy of declared column references.
