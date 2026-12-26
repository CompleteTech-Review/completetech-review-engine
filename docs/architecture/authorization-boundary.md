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
route records an unresolved-actor security denial. The ordinary API has no default
OAuth/session resolver or general action-to-role policy. The separately configured identity service described below supplies a
bounded session and repository-read resolver.

The resolver returns one verified actor, its tenant, and explicit `review`,
`tech_writer`, `review_read` or `session` grants. The protected route extracts its requested tenant and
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
converge; reuse with a changed payload fails. Tenant writes use
`openTenantDatabase.transaction(verifiedTenantId, operation, signal)`: the checked
factory owns Read Committed, transaction-local tenant binding, fixed search path,
confirmed commit, deadlines and discarded unsafe connections. The adapter never
wraps a raw pool or nests transaction control. An event ID already used by another
tenant remains invisible and cannot be acknowledged as a matching event.

The stores use separate runtime credentials and one trusted schema:

| Variable                              | Purpose                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------ |
| `AUTHORIZATION_TENANT_DATABASE_URL`   | Nonowner, non-bypass tenant role; only required tenant audit privileges. |
| `AUTHORIZATION_SECURITY_DATABASE_URL` | Separate global role; SELECT/INSERT on only the security denial table.   |
| `AUTHORIZATION_DATABASE_SCHEMA`       | Validated application schema for both stores; defaults to `public`.      |

Both connection variables must be set together. Neither falls back to
`DATABASE_URL`, which may be a migration credential. The config redactor censors
both credentials. Different URL strings alone do not prove separate roles: the
underlying checked tenant factory and security writer verify actual privileges.
Owner, superuser, bypass, cross-schema and column-only extra privileges fail
closed. No runtime principal receives grants through this code.

The global pool is private to the fixed denial writer. Each checkout discards
session state and fixes search_path to pg_catalog, the configured schema, then
pg_temp; URI namespace overrides are replaced. Aborting an in-flight global
write discards its checked-out connection. The tenant factory receives the same
AbortSignal. HTTP expiry may still race with a committed write, but never resumes
a handler. Close prevents new operations and closes both independent resources.
Migration/admin credentials are used only for provisioning and test inspection,
never passed to the production factories. This does not claim a deployed role
configuration or a live authenticated user.

Authorization waits at most five seconds. After expiry, an audit already in
flight may still commit, but the handler is never invoked. At most 128 unresolved
authorization decisions are admitted per process. An uncooperative resolver
continues to occupy its slot until it settles, so a permanently stuck resolver
can make protected routes unavailable; public and webhook routes remain separate.
This is a safety bound, not production capacity evidence.

## Scope and verification

The separately configured [GitHub user session server](github-user-sessions.md)
connects the boundary to state/PKCE login, encrypted tenant sessions, current
membership and repository-access checks, and a bounded repository review-read
endpoint. The ordinary API has no default identity resolver. Read access does
not grant review or Tech Writer command authority. This does not complete #287:
registered live credentials, deployed grants, and coverage of every sensitive
endpoint and command remain open. Future callers must use this boundary or an
equivalent shared authorization service, with demonstrated end-to-end evidence.

The API injection suite checks default denial, explicit grants, cross-tenant
denial, spoofed headers, audit-before-effect ordering, failures and late commits.
The database suite uses an owned PostgreSQL fixture with distinct narrow tenant
and security roles to verify actual records, concurrent equal retries, conflicting
and foreign-tenant IDs, column-only/cross-schema grants, cancellation, unavailable
credentials, rejection when PostgreSQL answers COMMIT with ROLLBACK after the
adapter completes, and recovery when confirmation is lost after a real commit.
The latter is a synthetic adapter-boundary failure, not a claim of a real network
fault.
The committed HTTP integration starts its own database fixture and loopback HTTP
listener, sends actual requests through an owned keep-alive client, and proves
durable audit-before-effect with a synthetic principal. It closes the client
sockets, listener and database fixture on exit. Database cancellation is tested
separately. The HTTP fixture disconnects a client while identity resolution is
held, then permits the real audit commit and verifies that the protected handler
never runs. It does not claim that client disconnect cancels the audit write. The
dedicated database CI job runs this integration explicitly; ordinary no-service
unit runs report its skip. Local test doubles prove hook control flow only; they
do not prove a live authenticated user or production database deployment.

## Source coverage inventory

This inventory describes the source tree, not a deployed authorization policy or
an exhaustive claim about future endpoints:

- `app.ts` installs the boundary for the ordinary API. Root, health and readiness
  are public. GitHub and Stripe webhook routes use their separate signature
  verification paths. The optional `/evidence/uploads` route uses its own Actions
  OIDC verifier; the boundary permits that exemption only for its exact POST path.
- `identity-application.ts` supplies the identity service resolver to that same
  boundary. Session, repository snapshot, snapshot refresh and logout routes
  declare `session`; the repository reviews route declares `review_read`.
  Login and callback are public entry points with their own identity flow and
  audit writes. See `identity-service.ts` and `github-user-sessions.md` for the
  distinction between these flows and trusted authorization.
- `sqliteDevelopment` skips this boundary and registers local draft routes under
  a separate development-only, loopback-restricted mode. It is not evidence of
  tenant authorization or audited human decisions.
- `packages/core/src/review-command.ts` parses commands only; it does not authorize,
  execute or audit them. No authority for a command follows from parsing it or
  from the `review_read` grant.

The injection tests in `apps/api/test/authorization.test.ts` demonstrate the
boundary with synthetic routes and principals. `identity-service.test.ts` also
exercises a session-backed review read, its tenant allow, unresolved denial,
matching-tenant and cross-tenant denial, and failure before a read when audit
persistence rejects. These use test doubles and do not prove deployed identities,
real database persistence, or authorization of a local policy operation. The
separate database and HTTP fixture evidence is described above.

Both issue criteria remain open. The security and authorization owner must identify
any qualifying local policy operation and its explicit authority before an
operation-specific integration can be designed. Future sensitive endpoints and
command execution require their own trusted identity, permission and audit
integration; operators must provision and verify deployed credentials and grants.
