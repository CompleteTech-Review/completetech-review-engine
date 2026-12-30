# Audit diagnostic attribution preview

`/dashboard-preview/audit` remains a fictional, local, read-only example with no
service calls, session, live data, export, or retry action. Its fixture now includes
multiple apps that share a delivery ID, an explicit redelivery identity, a review
failure attributed only to a run, and a secret-access attempt whose operation
attribution is unavailable.

Delivery references are identified by app ID and delivery ID, with the redelivery
ID included when present. This keeps equal delivery IDs from different apps and a
redelivery distinct. Run references use the run ID. A table reference links only
when the corresponding allowlisted detail exists; missing attribution is displayed
as `Unavailable` without a fragment link. Detail sections are derived from the
filtered event set, so each rendered link resolves and filters cannot leave
unrelated diagnostic sections behind.

The displayed summaries contain only the fixture classification, time, actor,
repository, references and fixed status text. Raw payloads, actor secrets and
exception text are not rendered. Filters remain exact actor, action, repository
and UTC time filters over the half-open interval `[from, to)`. This fixture does
not implement tenant authorization or establish a live audit feed. Any future
tenant diagnostic projection must follow the app-plus-delivery and run-reference
allowlist in [tenant diagnostics](tenant-diagnostics.md), keep unavailable
attribution explicit, and obtain trusted tenant-scoped summaries at its own
authorization boundary.
