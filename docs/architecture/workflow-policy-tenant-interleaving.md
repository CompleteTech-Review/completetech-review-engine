# Workflow validation policy tenant interleaving

`POST /workflow-versions/validate` captures a validated tenant policy snapshot
inside each authorized request. The route uses that request's gate requirements,
available pinned model inventory and per-node cost ceilings while constructing its
diagnostics. Policy reads can finish in any order; one request's snapshot must not
affect another request that happens to validate the same node IDs.

The `apps/api/test/workflow-policy-tenant-interleaving.test.ts` suite uses
`fastify.inject` and deferred policy reads to hold two tenant requests concurrently,
then returns the snapshots in reverse order. The snapshots vary gate requirements,
model inventories and cost limits. The suite checks model and cost diagnostic paths,
the always-incomplete response, and tenant plus actor attribution in authorization
audits. It also covers an unavailable reader followed by a refreshed read for the
same tenant, and confirms that an invalid graph does not invoke the policy reader.

This is local evidence for request isolation and reader failure handling with
in-memory authorization, audit and policy ports. It does not establish behavior of
production policy storage, a live identity provider, concurrent database
transactions, or activation and execution admission. Validation remains an
incomplete diagnostic: `valid` and `complete` stay false and the route does not
certify a workflow or add policy semantics.
