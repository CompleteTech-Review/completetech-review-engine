# Lock scope exit balance

`analyzeLockScopeExitBalance` is an internal offline helper for caller-normalized,
explicit finite paths. Each path supplies ordered acquire and release events,
canonical lock and scope identities, source locations, declared recursive depths,
and whether each acquisition succeeded. A failed try-lock adds no ownership.
Ownership is tracked independently for every lock and scope pair. Successful
recursive acquisitions must be released in reverse depth order, and reacquiring
after a balanced release starts a new ownership interval.

For each complete path, the helper reports only the first release unsupported by
the modeled ownership. The reason distinguishes a lock never acquired on that
path, a second release after a balanced acquisition, and a release whose depth
does not match the active recursive ownership. Findings include the release
location and the most recent successful acquisition location when available.
Paths are independent, so branches that reach a shared cleanup source location
can have different outcomes. Findings and paths are ordered deterministically.

The caller must enumerate every relevant event in path order and provide stable,
consistent identities. `entryOwnership: "known"` means no ownership enters the
modeled region unless represented by its events; `"unknown"` makes a release
that cannot be justified by explicit acquisitions inconclusive. Incomplete
paths are also inconclusive. Inputs are bounded to 1,000 paths and 1,000 events
per path; identifiers and source paths have bounded lengths. Results use
`model_inferred`: this helper does not parse code, infer control flow, establish
runtime behavior, inspect missing releases, analyze lock ordering, or model
scheduling. It does not change package exports, execution, UI, or policy.
