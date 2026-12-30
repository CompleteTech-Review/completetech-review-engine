# Velero label selection loss

`reviewVeleroLabelSelectionLoss` compares caller-normalized before and after resource
inventories with caller-normalized Velero schedule observations. Required backup
targets identify a resource by target ID and resolved namespace; inventory records
include resolved namespace, eligibility, and labels. Schedule selectors are evaluated
only when represented as exact `matchLabels` maps. The helper projects selected
required targets into `reviewBackupSchedules`, so coverage is evaluated across every
eligible schedule and overlapping schedules are retained.

## Results and uncertainty

A loss is reported only when the complete before snapshot has confirmed active
coverage and the after snapshot has no confirmed active coverage. A persistent gap
does not count as a new loss. Unsupported selector expressions are unknown. Unknown
pause state and incomplete inventories also make coverage inconclusive. Namespace
matching is exact, so a resource in `prod-2` does not match a requirement for `prod`.
Evidence lists the schedule identities whose selector or resource membership changed
and records whether each matched in both snapshots. Output ordering is deterministic.

Inputs are bounded to 1,000 required targets, resources per inventory, and schedules
per snapshot, 100 labels per record, and 10,000 total label references. Duplicate
target IDs within an inventory, duplicate required targets, sparse arrays, and
malformed input throw the fixed `invalid normalized input` error. Inputs are not
mutated. Results are `model_inferred` configuration evidence only.

The helper is internal to `packages/evidence/src`; it does not access a cluster,
execute backups, validate recovery, or promise a recovery outcome. The caller must
establish source provenance, inventory completeness, namespace resolution, and
resource eligibility.
