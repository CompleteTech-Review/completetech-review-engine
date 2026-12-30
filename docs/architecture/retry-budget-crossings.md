# Retry budget crossings

`assessRetryTimeEnvelopeCrossings` compares two caller-normalized snapshots for
one repository. It matches stable caller-supplied policy IDs, validates each
source against its snapshot revision, and reuses `assessRetryTimeEnvelopes` for
the exact worst-case schedule. A crossing is reported only when a complete,
source-compatible policy changes from fitting its overall deadline to exceeding
it. Since the whole schedule is recalculated on both sides, combined changes to
attempt count, per-attempt timeout, delay bounds, and deadline can produce a
crossing even if individual changes do not.

Policies already exceeding at the earlier revision are placed in
`existingOverruns`. Missing policies, incompatible source locations, incomplete
snapshots, missing or inconsistent delay bounds, and unsafe arithmetic remain
unassessable. An exact fit is within budget; zero delay bounds are valid. Results
are sorted by policy ID, capped at 1,000 policies per snapshot, and preserve both
revision-specific envelope checks and source locations.

This internal helper does not select retry limits, run retries, infer framework
defaults, or conflate worst-case schedules with measured latency. The caller
must authenticate and bind both normalized snapshots and their source
coordinates to the intended repository revisions. `static_tool` is an evidence
ceiling and does not attest that source extraction, tests, executions, drills,
load tests, or live systems ran.
