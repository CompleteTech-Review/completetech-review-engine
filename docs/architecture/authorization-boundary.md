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
protected operation itself. The identity service can update session state while
resolving credentials, as described below. There is no default identity, role
grant, superuser bypass or request-header permission mechanism. With no resolver,
a protected route records an unresolved-actor security denial. The ordinary API
has no default OAuth/session resolver or general action-to-role policy. The
separately configured identity service supplies a bounded session and
repository-read resolver.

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
  are public. GitHub and Stripe webhook routes each verify their own signatures.
  After GitHub signature verification, the configured acceptance store resolves
  a tenant route from the server-configured App identity and delivery installation.
  In a tenant transaction it rechecks the installation and, when the delivery
  identifies a repository, its repository binding. GitHub ingress commits a
  durable delivery and outbox reference and acknowledges only confirmed queued state. See
  [durable webhook ingress](durable-webhook-ingress.md).
  Stripe ingress sends a minimized provider event without tenant attribution to
  the configured sink after signature verification and event validation. With no
  sink, the route returns `503`. The shipped PostgreSQL store (`openPaymentEventStore`)
  clears the database session and supplies no tenant context, so forced row-level
  security rejects the insert. The route returns `503` and no event is stored. See
  [payment events](payment-events.md).
  Neither ingress path writes an authorization `AuditEvent`.

  The optional `/evidence/uploads` route uses its own Actions OIDC verifier. The
  boundary permits that exemption only for its exact POST path. After OIDC
  verification, `authorizeAndConsume` makes a separate admission decision before
  ingestion. The PostgreSQL admission store uses a trusted server-side mapping
  from the GitHub repository ID to a tenant. It requires a dedicated admission
  login authorized for that tenant, an active review installation and repository
  binding, and an unexpired approval for the review run and head that matches the
  pinned workflow ref and SHA, GitHub run and attempt. The approval also supplies
  the tool provenance used for ingestion.
  On acceptance, PostgreSQL adds an `evidence_upload_receipts` row with the tenant
  and installation IDs, token digest (derived from the issuer and token ID), token
  expiry and admission time for replay prevention and installation quota checks.
  Neither acceptance nor refusal writes an `AuditEvent`. See
  [upload admission](upload-admission.md) for freshness and provisioning requirements.

- `identity-application.ts` supplies the identity service resolver to that same
  boundary. Session, repository snapshot, snapshot refresh and logout routes
  declare `session`; the repository reviews route declares `review_read`.
  Before attempting an authorization audit, the resolver can revoke the presented
  session when the GitHub identity or local membership is missing or no longer
  matches. A successful `refreshSession` call updates the last-seen timestamp and,
  when local privileges change, can rotate the session credential and CSRF nonce
  and clear the permission snapshot, even on a session read.
  For a same-tenant refresh with a valid session and CSRF value, the resolver can
  clear the old snapshot via `beginPermissionRefresh` before the authorization audit.
  If the subsequent GitHub user lookup fails, the API can return 503 with the
  snapshot still cleared and no decision record in either audit store.
  Protected handlers, including the handler that completes the refresh, run only
  after the allow decision commits. Resolver changes can already be committed
  when an audit write fails and the API returns 503.
  After the middleware allow commits, the review store rechecks local eligibility
  before returning any review data. If that recheck denies the read, the handler
  writes a separate tenant `review_read` denial with reason `access_denied`. It
  returns 403 after that denial commits, or 503 if the denial write fails.

  Login and callback are public entry points. Login starts OAuth by storing state
  and redirecting without an authorization audit. After validating the browser
  state, the callback consumes the one-use state before exchanging the code or
  attempting either audit write. A state mismatch returns before either audit
  write. The callback audits session allows and denials for missing identity or
  membership once it reaches those decisions. It writes the denials to the
  security audit store. On the allow path, it revokes the previous session if
  present before writing the tenant allow. It creates the replacement session
  only after the allow commits. State consumption and session revocation commit
  separately from the audit. If an audit write fails before commit, the callback
  can return 503 with the state already consumed and no callback decision
  recorded. On the allow path, the old session can already be revoked at that
  point, leaving the user without a replacement.
  See `identity-service.ts` and `github-user-sessions.md` for the
  distinction between these flows and trusted authorization.

- The `identity-cleanup` command runs outside the identity service. An operator
  or scheduler must be authorized to access the private identity bundle and act
  for the selected tenant. The command uses the bundle's checked, restricted
  identity database credential. In a tenant-scoped transaction, both deletes
  also filter by the configured GitHub App namespace and ID. The database clock
  limits deletion to expired OAuth states and sessions that have reached token
  or absolute expiry or have been idle for at least 30 minutes. The command
  deletes at most 100 rows of each kind per call and prints only deletion counts
  on success. It runs outside the API middleware and writes no caller
  authorization `AuditEvent`. See [operator cleanup](github-user-sessions.md#operator-cleanup-of-expired-identity-data).

- `sqliteDevelopment` skips this boundary and registers local draft routes under
  a separate development-only, loopback-restricted mode. It is not evidence of
  tenant authorization or audited human decisions.
- `packages/core/src/review-command.ts` parses commands only; it does not authorize,
  execute or audit them. No authority for a command follows from parsing it or
  from the `review_read` grant.
- The comments-only Tech Writer planner path handles `/approve-plan` for a matching
  preview as a dry-run approval and `/write` for an approved preview as a dry-run
  receipt. For a matching live comment on an issue with a stored preview, a
  recognized `/answer` gets an `unsupported` outcome and can receive a reply
  saying regeneration is unavailable. Malformed commands can receive fixed help
  through the same receipt flow.
  `packages/planner/src/runtime.ts` checks live GitHub repository permission.
  `packages/db/src/planner-store.ts` keeps the initial decision in `planner_attempts`;
  `planner_delivery_observations` records fresh outcomes, including later denials
  when permission changes. `planner_interview_observations` records decisions on
  registered checkbox edits, and `planner_interview_answers` stores accepted
  choices. The processor sends no reply for these edits. See
  [planner comment runtime](planner-comment-runtime.md).
  These records are outside the shared API middleware and are not `AuditEvent`
  records; they do not close either issue criterion. The path does not write plans
  or GitHub objects other than comments.

  Locally, `ctr-planner preview` stores an unverified preview version for a
  repository and issue. `ctr-planner register-round` binds an existing bot comment
  and questions to an interview with a stored preview. Both commands use private
  configuration to select a single tenant and a checked database credential.
  The store requires a current planner App repository binding for that tenant.
  Registration fetches the live comment and issue with the bound installation and
  checks the comment ID and issue, bot authorship by the bound GitHub App, and exact
  body match. These local writes run outside the API middleware with no verified
  operator, explicit action grant or allow or deny `AuditEvent`.

  `ctr-planner process` takes an outbox UUID for the tenant selected by the same
  private planner configuration. It uses the same processor as the queue worker.
  The store requires a queued planner outbox entry for a signature-verified
  `issue_comment` delivery and checks that the retained request matches the
  stored delivery and the current planner App installation and repository binding.
  For a command, the processor checks the GitHub comment author against the live
  comment, looks up live repository permission and records the outcome under
  command-specific rules. Approval and write dry runs require `admin`, `maintain`
  or `write` permission and the matching preview version and hash. The write dry
  run also requires a stored approval. After recording a decision, the processor
  can post a reply through the bound GitHub App when the receipt send checks pass.

  For a checkbox edit to a registered round comment, the shared processor verifies
  the live bot comment against the signed edit. The webhook sender identifies the
  human editor, and the bound GitHub App's bot is the comment author. The processor
  checks the editor's current GitHub repository permission. Acceptance requires
  `admin`, `maintain` or `write` permission and one valid choice per question.
  For an accepted edit, the store writes one row per question to
  `planner_interview_answers` in the same transaction as the decision in
  `planner_interview_observations`. The checkbox path runs outside the API
  middleware and emits no authorization `AuditEvent` for the editor.

  The local command runs outside the API middleware with no verified operator,
  caller-specific grant or caller authorization `AuditEvent`.

- The [model registry operator](model-registry.md#operator-trust-boundary)
  has local provider configuration commands. `connection` registers a provider
  endpoint and its initial disabled state, an operation covered by CTR-REQ-005.
  `model` registers a model version linked to an exact connection version.
  `enable-connection` and `enable-model` change version enablement, and
  `revoke` permanently revokes a connection version.
  The documented boundary relies on a trusted administrator or authorized service
  using a dedicated, restricted tenant-service credential (`REGISTRY_DATABASE_URL`).
  The checked database factory scopes PostgreSQL row-level security to the
  tenant UUID supplied by the operator for each transaction.
  `operator-command.ts` calls the registry store directly. The changes can commit
  outside the API middleware without a verified actor or explicit action grant.
  The commands produce no allow or deny `AuditEvent` records.

  `read` prints the selection for an exact model version to stdout. The selection
  includes the connection's vault reference and, when present, the latest activation
  review's evidence URL and reviewer ID. The privileged read uses the same checked
  registry database credential and transaction-local tenant scope described above.
  It runs outside the API middleware with no caller-specific read grant or allow
  or deny authorization `AuditEvent`. The
  [caller-filtered catalog](model-registry.md#unregistered-catalog-source-seam-refs-330-287-328)
  still has no registered route. Its integration requires a verified actor and
  tenant, an explicit permitted set of model versions, and a committed audit
  decision.

  The same CLI's `probe` records model health outside the API boundary. A managed
  `probe` can make live inference requests and stores a probe receipt with the
  health update when it records a result. See [model probe receipts](model-probe-receipts.md).
  `enable-subscription` uses a separate terms gate and tenant-specific database
  login authorization. Its activation receipt records the database login and
  review revision without writing an authorization `AuditEvent`. See
  [connector terms guard](connector-terms-guard.md).

  `invoke` uses mock by default. With `REGISTRY_PROVIDER_MODE=anthropic`, a trusted
  operator can send operator-supplied messages to Anthropic. The managed runtime
  requires an exact enabled model and connection, checks revocation, the approved
  provider binding, current health and the applicable activation review, then
  resolves the mounted credential. It rechecks the selection and approval before
  dispatch. The CLI supplies no verified actor or actor-specific grant and writes
  no allow or deny `AuditEvent`. See
  [managed Anthropic composition](model-registry.md#managed-anthropic-composition).

The injection tests in `apps/api/test/authorization.test.ts` demonstrate the
boundary with synthetic routes and principals. `identity-service.test.ts` also
exercises a session-backed review read, its tenant allow, unresolved denial,
matching-tenant and cross-tenant denial, a separate denial after a middleware
allow, and failure before a read when audit persistence rejects. These use test
doubles and do not prove deployed identities, real database persistence, or
authorization of a local policy operation. The separate database and HTTP fixture
evidence is described above.

Both #287 criteria remain open. Middleware coverage must extend to every sensitive
endpoint and command, and allow and deny decisions must have `AuditEvent` records.
The security and authorization owner must define explicit actor grants for the
sensitive identity, planner and registry commands, identify other uncovered
sensitive operations, and demonstrate trusted identity, permission and durable
audit coverage. Operators must provision and verify deployed credentials and
grants.

## Grant matrix and role coverage (#289)

The API test `authorization-grant-matrix.test.ts` checks each current protected
middleware action (`review`, `tech_writer`, `review_read`, `session`) against
no grant and each single explicit grant. It checks the decision record, handler
ordering, denial without handler effects and audit-store failure. The API's
normal Vitest test command includes this file, and CI invokes `pnpm test`.
These synthetic routes and principals exercise the hook, not a deployed identity
or every real action. Existing boundary tests also cover cross-tenant requests,
unknown actions, concurrency and delayed or failed audits.

This is not the role-by-sensitive-action matrix requested in #289. The role
catalog describes seven roles, but the middleware has no general role-to-action
policy and the trusted resolver supplies explicit grants, not roles. In
particular, model endpoint administration and fail-closed overrides are not
represented in this middleware's action vocabulary. The source inventory above
identifies paths outside the boundary and their audit gaps. The owner must decide
any unresolved role permissions; the authorization middleware and action owners
must implement the missing policy and integrate sensitive actions before tests
can establish every role/action allow and deny, including audit and side effects.
CI can run the existing grant checks, but complete role-matrix coverage remains
open and cannot be inferred from those checks.
