# Velero schedule cutover coverage

`reviewVeleroScheduleCutover` checks caller-normalized planned occurrence
timestamps for required targets across a bounded cutover window. Callers provide
schedule identities, explicit target membership, half-open active intervals,
planned timestamps in epoch milliseconds, and a maximum permitted interval. It
does not parse cron expressions or inspect a cluster.

Occurrences are combined across every eligible schedule for a target before
intervals are checked. Identical timestamps collapse into one observation while
retaining all contributing schedule identities in deterministic order. Only
adjacent distinct observations are compared, and an interval equal to the
maximum is accepted. A gap is reported only when both a start boundary at or
before the window and an end boundary at or after the window are present. If
either boundary is absent, or any schedule has unknown target membership, the
assessment is `unknown` and does not claim a proven gap. A schedule with no
active intervals contributes no planned occurrences, which represents a paused
or otherwise inactive schedule for this calculation.

The cutover window is limited to 31 days, with bounded target, schedule, and
occurrence counts. Results and witnesses are deterministic and carry
`model_inferred` evidence. This evaluates planned coverage only. It does not
establish that a backup ran, succeeded, was retained, or can be restored. It
contacts no cluster and performs no backup or restore. The caller remains
responsible for the correctness and completeness of all normalized inputs.
