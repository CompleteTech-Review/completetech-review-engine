# Offline agent rerun request boundary

`requestAgentRerun` is the offline request handler behind one agent card's rerun
control. Its caller supplies the current actor binding and current permission
snapshot. The handler applies `permissionSnapshotRepositories` with that exact
tenant, session, GitHub user, app namespace and App ID, and accepts only the
requested repository and installation pair while the snapshot is unexpired.
Unavailable, mismatched and expired snapshots deny the request before the
authorizer or queue is called.

The injected authorizer receives the actor, tenant, repository, agent, run and
reviewed head. An allow is accepted only when its returned agent, run and head
match exactly. A denied or mismatched decision is audited as denied. Authorization
errors are audited as unavailable. The audit port receives only the bounded
outcome and must acknowledge before an allowed request reaches the queue. An
audit failure returns unavailable and prevents handoff. The queue receives the
stable caller supplied request ID with the exact binding; retries therefore
reuse identity and queue deduplication remains the queue port's responsibility.
Results expose only `queued`, `denied` or `unavailable`, never provider details.

Focused offline tests cover expiry, installation/repository binding, unrelated
agents, changed heads, explicit denial, failed audit ordering and enqueue retry
identity. This module does not select roles, add a route, start Temporal work or
charge billing. Production identity resolution, authorizer and durable audit and
queue integrations remain to be connected by their owners; offline fakes prove
only this handler boundary.
