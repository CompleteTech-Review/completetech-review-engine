# Velero storage write mode

`reviewVeleroStorageWriteMode` joins the existing Velero schedule and backup
storage location coverage assessment with caller-normalized access mode
observations. Schedule, location, mode, and inventory evidence must refer to the
same revision. A location is matched by namespace and name, and an omitted
schedule location resolves only through the coverage check's uniquely observed
default in that namespace.

An active schedule with a current `read-only` mode observation is reported as a
`read-only-destination`. A current `read-write` observation is an explicit
writable control. Paused schedules, missing locations, unresolved locations,
unknown modes, contradictory observations, and stale mode evidence have separate
statuses. Duplicate location names in different namespaces remain independent.
Restore-only use is retained as `restore-only`, since a read-only Velero
destination can support restore reads while refusing backup writes.

The checker is deterministic and bounded to 1,000 schedules, 1,000 locations,
and 1,000 mode observations. It accepts offline normalized data and does not
contact Kubernetes, Velero, or storage. Its `model_inferred` result establishes
neither that configuration was applied nor that a backup write succeeded. It
does not probe storage, execute backups, or perform a recovery drill. The caller
is responsible for the provenance and revision binding of its input evidence.
