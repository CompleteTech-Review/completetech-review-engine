# Incremental review planning

`planIncrementalReview` computes offline work from a trusted, complete comparison
between two distinct SHA-1 or SHA-256 commits. It selects agents whose supplied
exact repository-relative path scopes intersect either side of a changed or renamed
file. Every supplied open finding is scheduled for verification at the new head,
including findings outside the changed paths. Closed findings are omitted. Invalid,
duplicate or oversized input rejects the whole plan. Paths are literal, not globs.

The caller must authenticate tenant and repository, pin and verify both commits,
provide the complete diff, authoritative complete agent scopes and all open
findings, and apply the routing and policy floor. This component cannot prove
those facts. It does not run agents, perform finding verification, infer resolution,
persist history, handle stale results, or authorize a passing outcome. A plan is
not evidence that work ran. The existing worker executes a fixed mock and the
normalized finding store is not an incremental multi-agent append interface.
Integrators must connect the planner to durable execution and finding lifecycle
and preserve incomplete status when required work fails. The line anchoring and
resolved/regressed dependency and stale-SHA history remain separate work.
