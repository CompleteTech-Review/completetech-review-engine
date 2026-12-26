# In-process fair dispatch selection

`selectFairDispatch` chooses at most one already eligible job per call. The caller
supplies trusted tenant and endpoint identifiers, the current global in-flight
count and limit, and a count and limit for each endpoint. Missing endpoint entries
are unavailable. Counts and limits must be nonnegative safe integers; invalid
inputs are rejected. Higher numeric priority wins within a tenant among jobs with
available endpoint capacity, with input order breaking ties. The input is unchanged.

Eligible tenants are sorted by identifier using JavaScript string ordering. The
selector chooses the first tenant after the previous selected tenant, wrapping at
the end. Pass the returned cursor to the next call, including after an empty
selection; this also works when a tenant leaves or arrives. An exhausted global
limit or unavailable endpoints return no job and preserve the cursor. A caller must
remove selected jobs, reserve capacity and update counts before the next decision,
then release counts on completion. Decisions and those updates must be serialized
by the caller; this pure selector does not reserve capacity or authorize jobs.
Independent or concurrent callers with stale snapshots can exceed limits. Use
identifiers from a trusted source, not request-supplied fairness identities.

The deterministic test fixture holds 1,000 jobs for tenant `a`, introduces tenant
`b` on decision four, and keeps one endpoint saturated. Its 12 selections are
`a, a, a, b, a, b, a, b, a, b, a, b`; each `b` selection uses the available
endpoint. This is a repeatable selector-level distribution check, not a live
throughput benchmark. It assumes the caller keeps offering the same eligible jobs
and fresh capacity; it does not establish fairness across schedulers or guarantee
lower-priority jobs will run under a continuous higher-priority stream.

Transport delivery, distributed coordination and locking, endpoint rate policy,
integration with workflow admission, and live load testing remain future work.
Revert the selector export and this change together to roll back the capability.
