# pgBackRest full retention mode transition

`comparePgBackRestRetentionModeTransition` models full backup retention across two
configurations for the same evaluated instant and caller supplied restore point
horizon. It is a direct evidence module and is not connected to package exports,
configuration parsing, a sandbox, or a UI.

## Input and selection contract

Each snapshot supplies normalized full retention policies with stanza, repository,
mode (`full-count` or `time`), quantity, optional time unit, and source file and line.
Quantities follow `backup-retention-review`: positive decimal integer strings up to
nine digits; units are explicit `hour`, `day`, or `week`, and count policies have no
unit. More than one policy for a stanza and repository is ambiguous, even when the
declarations happen to agree. Missing policies and malformed quantities or units
remain unknown. Source coordinates are preserved in the result.

Full backup timestamps are caller supplied separately for each stanza and
repository as ISO-8601 instants with `Z` or a numeric UTC offset. Timestamps after
the shared evaluation instant are ignored. Count mode selects the newest configured
number of supplied full backups. Time mode selects timestamps on or after its
cutoff and also keeps the newest supplied full backup before the cutoff, preserving
the boundary backup. Timestamps are not assumed to follow a schedule.

Coverage asks whether the selected set includes a backup at or before the instant
that begins the required horizon. If the supplied history itself does not reach
that instant, coverage is `unknown` with `incomplete-history`; a known history that
reaches it but whose retained set does not is a `shortfall`. Results are sorted by
stanza and repository, keep source locations, and remain `model_inferred`.

## Limits

This is hypothetical timestamp selection only. Caller supplied timestamps do not
prove that backups exist, succeeded, are unexpired, or can be restored. The model
does not perform expiration, infer a schedule, or claim recoverability. The caller
must supply a valid inventory, evaluation instant, configuration provenance, and
required horizon. No live pgBackRest behavior is exercised.
