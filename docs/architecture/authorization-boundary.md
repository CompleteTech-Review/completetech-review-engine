# API authorization boundary (partial #287)

The API registers a deny-by-default `onRequest` hook before its routes. An
unclassified registered route returns `403` only after an unknown-action denial
has committed to `security_audit_events`. When the audit store is unavailable it
returns `503`; it never invokes the handler. Unmatched paths retain the ordinary
404 response because no handler exists.

The current root, health and readiness routes explicitly declare themselves
public. The webhook POST route declares its separate webhook authentication
boundary and continues to verify its GitHub signature. That declaration does not
authorize a human action or acknowledge a webhook. New routes must either have a
reviewed public/transport exemption or declare a protected action and target.

## Protected route contract

`BuildAppOptions.authorization` is server configuration. Its optional resolver
must authenticate credentials and resolve current membership and grants from
trusted server state. It receives an AbortSignal and must not perform the
protected operation itself. There is no default identity, role grant, superuser
bypass or request-header permission mechanism. With no resolver, a protected
route records an unresolved-actor security denial. OAuth/session authentication
and the action-to-role policy are still missing; this PR does not invent them.

The resolver returns one verified actor, its tenant, and explicit `review` or
`tech_writer` grants. The protected route extracts its requested tenant and
scope separately in `onRequest`, before body parsing; the target must derive from
route parameters or other already-available request metadata, not a request body. A mismatching tenant is denied even if the actor has the
requested action. The mismatch record belongs to the verified actor's tenant;
no foreign tenant or SHA is written. For a matching tenant, an absent grant is
denied. A malformed resolver result or target fails closed.

For a verified identity, allow and deny decisions commit through the existing
append-only `audit_events` table. The typed writer records only the actor,
tenant, action, scope, optional matching-tenant SHA, outcome and fixed reason.
No request body, cookie, token, role header or free-form details is stored.
Unknown identities and unknown route actions use the separate security store
without a fabricated tenant or actor. A missing audit store, write error or
unconfirmed commit prevents the handler. Audit and business actions are separate:
this is evidence of an authorization decision, not proof the business operation
succeeded.

Each decision has a server-created UUID. Equal retries of the tenant writer
converge; reuse with a changed payload fails. Transactions explicitly use Read
Committed so equal concurrent retries do not depend on the database or role
isolation default. The writer is separate from business
transactions. Connection acquisition, statements and query waits are bounded,
and failed transactions discard their connection. Database ownership boundaries
and append-only owner limitations are those of the existing audit migrations.
No schema, role grant, retention or purge policy is changed.

Authorization waits at most five seconds. After expiry, an audit already in
flight may still commit, but the handler is never invoked. At most 128 unresolved
authorization decisions are admitted per process. An uncooperative resolver
continues to occupy its slot until it settles, so a permanently stuck resolver
can make protected routes unavailable; public and webhook routes remain separate.
This is a safety bound, not production capacity evidence.

## Scope and verification

This is a middleware and persistence integration slice. It does not complete
#287: no sensitive human endpoint or command dispatcher exists in the current
API, and the live identity, membership and role-to-action policy remain to be
connected. Future sensitive endpoints and commands must use this boundary or an
equivalent shared authorization service. The two issue acceptance criteria remain
open until those end-to-end paths are demonstrated.

The API injection suite checks default denial, explicit grants, cross-tenant
denial, spoofed headers, audit-before-effect ordering, failures and late commits.
The database suite uses an owned PostgreSQL fixture to verify actual tenant and
security records, equal retry convergence, recovery after a lost commit acknowledgement, conflict rejection and append-only
behavior. Local test doubles prove hook control flow only; they do not prove a
live authenticated user or production database deployment.
