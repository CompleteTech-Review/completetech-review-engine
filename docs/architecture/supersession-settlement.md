# Supersession settlement composition

This process-local composition joins the model-call coordinator to the narrow tenant
settlement operation. Existing components already cancel registered calls and settle
reservations for a stored cancelled run. This composition waits for every registered
call to finish before asking a trusted verifier to confirm the exact tenant, repository,
pull request, run and stale head, an authoritative cancelled outcome, and complete
usage recording. Only then does it invoke settlement with the tenant, run and head.
The database independently locks and checks the cancelled run and head. A previously
completed local run is preserved and never sent to settlement.

The caller must authenticate and authorize each binding, ensure all model calls for
it are registered before cancellation, prevent work in other processes, and supply an
authoritative verifier. The verifier must revalidate tenant and run ownership, head
staleness, the durable terminal decision and completed usage recording after the calls
drain, on every attempt. It must coordinate those facts with concurrent writers so
that usage cannot arrive after confirmation and the stale decision remains valid.
The database operation alone does not establish these conditions. Do not expose this
trusted interface directly to untrusted requests.

An unresolved provider call keeps settlement waiting. Verification errors, uncertain
outcomes, settlement errors (including ambiguous commits), and closed reservations
without settlement IDs return pending reconciliation. Retry revalidates and invokes
the idempotent database operation without dispatching model calls; concurrent attempts
are coalesced locally. Closed rows without settlements require separate reconciliation.
The caller must retain and schedule pending work durably and handle process restarts;
local state and completed decisions do not survive restart. A drain that never finishes
requires operator/provider reconciliation, not an assumption that abort freed funds.

No live signal routing, durable cross-process coordination, deployment or live provider
and database test is added. See [model-call supersession](supersede-model-calls.md)
and [reservation settlement](superseded-reservations.md) for their boundaries.
