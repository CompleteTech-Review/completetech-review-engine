# RaceWatch lock-join dependency check

`findLockJoinDependencies` is an internal, bounded Tier 0 helper for RaceWatch.
It accepts caller-normalized finite observations of blocking joins and worker
lock acquisitions explicitly bound by `pathId`, `joiningActor`, `joinedActor`,
held exclusive locks, and required acquisitions before worker completion on the
same feasible path.

The helper reports a finding only when a feasible blocking join observes an
active (not completed, not cancelled before join) worker while holding one or
more unreleased exclusive locks that the same worker must acquire before
completion on the same feasible path. Each finding includes the sorted matching
lock identities, the join source location, and the worker acquisition source
locations.

Completed workers, cancelled-before-join workers, nonblocking polls, released
locks, shared locks, optional acquisitions, acquisitions ordered after
completion, infeasible paths, and unrelated workers or paths are excluded.
Incomplete snapshots, incomplete paths, unknown worker states, and unknown
acquisition orders are reported as inconclusive rather than resolved as clean
or defective. Exact duplicate observations are deduplicated, and findings and
inconclusive entries are returned in deterministic sorted order.

The inventory is bounded to 2,000 join observations, 2,000 acquisition
observations, 100 held locks per join observation, identities of 256
characters, and repository-relative slash-separated paths of 1,024 characters
with no empty, `.` or `..` segments.

All results and findings carry `model_inferred`, so they remain advisory under
the RaceWatch rubric. This helper does not execute threads, inspect source code,
or establish that a deadlock occurred.
