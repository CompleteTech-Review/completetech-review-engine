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

## Offline result history projection

`projectResultHistory` labels every supplied result against a supplied current head
and returns all of them in input order. Only matching-head results participate in
its provisional conclusion. A missing or incomplete required agent makes that
conclusion incomplete; otherwise a current blocker blocks. Duplicate result IDs
or multiple current results for one agent are rejected instead of choosing by
arrival order. A late result for an older head remains visible and stale. The
projection does not mutate or store its input. It accepts SHA-1 and SHA-256, with
one hash width per snapshot.

The caller must authenticate tenant and PR scope, provide the authoritative current
head and complete durable history and required-agent set, and evaluate findings,
verification, policy and execution outcomes before publication. This projection
is not connected to the dashboard, persistence, worker or GitHub checks, and it
cannot prevent a concurrent push after the snapshot. Integration must revalidate
head and authorization at publication and serialize or reconcile concurrent
updates. In particular, the projection is not proof of a passing review.
