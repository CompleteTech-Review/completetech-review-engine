# Restic policy group mergers

`reviewResticPolicyGroupMergers` compares the partitions induced by caller-supplied
base and head restic grouping settings over the same synthetic snapshot population.
The helper uses the explicit `host`, `paths`, and `tags` dimension conventions from
[restic grouping drift](restic-grouping-drift.md). Reordered or repeated grouping
dimensions are canonicalized, path and tag sets are order-insensitive, an explicit
empty dimension list is distinct from unknown grouping, and no restic defaults are
inferred.

## Input assumptions

The caller supplies at most 10,000 snapshots and 1,000 per-repository policies.
Each snapshot has a unique opaque snapshot ID within its repository and caller
normalized host, path, and tag values. Repository and snapshot identifiers must be
opaque ASCII labels. Each policy supplies one retention count and explicit base and
head grouping settings for its repository. Snapshot attributes and policy settings
are synthetic inputs; they are not collected from restic or validated against a
live repository. A snapshot with no matching policy is rejected.

For an explicit setting, a group is the equality class of the selected dimension
values within one repository. With no dimensions, every snapshot in that repository
belongs to one group. If either setting is unknown, that repository is reported as
unknown and no partition result is inferred.

## Output and bounds

The report assigns deterministic opaque `group-NNNN` IDs and includes group and
snapshot counts. A merger is a current group containing snapshots from more than
one former group. Those former groups share the policy's current retention count;
the report makes no prediction about which snapshots restic retains or deletes.
Split and merge counts describe the partition relation, including simultaneous
splits and merges.

Aggregation uses maps over snapshots and group overlaps, with sorting for stable
IDs and output. It does not enumerate snapshot pairs. Snapshot IDs and raw host,
path, and tag values do not appear in the output. Identical dimension values in
different repositories are analyzed independently.

All observations carry `model_inferred`. The helper is internal and standalone; it
does not invoke restic, access repositories, establish effective configuration,
or demonstrate backup integrity or recovery success. Live normalization and any
integration with the RecoveryGuard manifest, sandbox, or UI remain open.
