# Velero volume retention fit

`reviewVeleroVolumeRetentionFit` composes the normalized volume coverage and
retention objective reviews. Both inputs must use the same namespace and schedule
identities. A required volume meets its objective when one enabled schedule
explicitly selects the workload, explicitly includes the volume data, and has a
resolved lifetime at or above that schedule's explicit objective.

Schedules remain independent. An enabled schedule that selects only the workload
definition cannot contribute its lifetime to another schedule that includes the
volume. The report retains qualifying, shortfall, and unknown schedules separately.
Unresolved lifetimes, missing defaults, unknown selection, and conflicting
declarations remain unknown. A qualifying schedule is sufficient to establish a
declared configuration fit even if another candidate is unknown.

This is a `model_inferred` offline configuration review. It uses caller-supplied
normalized data, makes no assumptions about Velero defaults, and does not inspect a
cluster or backups. It does not establish that a backup ran, that volume data exists
in a backup, or that recovery can succeed.
