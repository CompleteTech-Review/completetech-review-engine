# Admitted incremental comparison

The worker's internal `readAdmittedSnapshot` reads the canonical admitted capture,
checks its digest, row binding, pinned tenant, run, repository, PR and head, and
returns the checked snapshot without making an incremental eligibility decision.
`planAdmittedIncrementalComparison` uses that reader and the offline
`planIncrementalReview` planner.

A plan is available only when the capture's recorded PR base SHA or merge-base
SHA equals the previous reviewed SHA. In that narrow case, the admitted file list
is used as the comparison: rename entries contribute both filenames, and removed
files remain changed paths. If neither recorded origin matches, the capture may
still be returned as checked, but no plan is produced because a cumulative PR
file list cannot establish the between-push delta.

The caller supplies complete agent scopes and finding inventory. Every open
finding is scheduled at the captured head, and agents are selected by exact path
intersection. This offline adapter does not infer a diff, execute workers, persist
results, resolve findings, or establish publication authority. The capture reader
provides a point-in-time authorization read; callers remain responsible for
current authorization and head checks before later effects.
