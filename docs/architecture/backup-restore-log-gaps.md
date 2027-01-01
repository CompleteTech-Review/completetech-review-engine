# Backup restore log gap evidence

`reviewBackupRestoreLogGaps` compares caller-normalized retained base backups,
explicit target positions and available transaction log intervals. Each timeline
has an independent completeness assertion. A base is eligible when its completion
position is at or before the target. The helper merges overlapping and adjacent
half-open log intervals and reports the first uncovered span for each eligible
base; a target is reachable when at least one eligible base has continuous coverage
to the target. Targets before all supplied bases remain unknown.

Inputs are limited to 100 timelines and 1,000 total bases, targets and log
intervals. Identities are validated and unique within their respective timeline
collections. Positions are canonical nonnegative decimal strings, bounded to 128
digits and compared without floating point conversion. Timelines are assessed
independently, and incomplete inventories remain unknown even when supplied ranges
appear continuous.

This is bounded offline evidence at `model_inferred`. The caller supplies and is
responsible for the identity, ordering and provenance of observations. The helper
does not inspect repositories, verify archive availability, perform recovery, or
establish that a restore drill succeeded.
