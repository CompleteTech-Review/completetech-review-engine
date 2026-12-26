# GitHub user sessions and scoped review reads

Refs #284, #759 and #287; CTR-REQ-001, CTR-REQ-012, CTR-REQ-005 and CTR-REQ-030.
This is an identified engineering replacement contract; original Product Spec
sources have not been recovered. Source integration does not prove a registered
GitHub App, deployed roles, live user consent, or complete dashboard authorization.

## Supported serving topology

The identity server is an explicit alternative entry point for the same API
application. It retains the normal public health and signed webhook routes,
installs the default-deny authorization hook with the actual identity resolver,
and adds login, callback, session/logout and scoped review-read routes. It does
not run a second server beside the ordinary API on the same port.

```sh
pnpm --filter @ctr/api identity:serve --configuration /run/secrets/ctr-identity.json
# After the normal package build/deployment:
node apps/api/dist/serve-identity.js --configuration /run/secrets/ctr-identity.json
```

The bundle is a canonical absolute nonsymlinked regular file, owned by the runtime
user or root, with no group/other permissions, and at most 64 KiB. It is loaded
once; changes require a controlled restart. Secret values must never appear in
command arguments or diagnostics. The bundle has these exact fields:

| Object        | Required fields                                                          |
| ------------- | ------------------------------------------------------------------------ |
| root          | `publicOrigin`, `github`, `sessionKeys`, `database`                      |
| `github`      | `clientId`, `clientSecret`, `appId`, `namespace` (`review` or `planner`) |
| `sessionKeys` | `activeKeyId`, `keys` (key ID to base64-encoded 32-byte random key)      |
| `database`    | `identityUrl`, `tenantAuditUrl`, `securityAuditUrl`, `schema`            |

`publicOrigin` is the exact HTTPS browser origin and the registered callback is
`<publicOrigin>/auth/github/callback`. The operator must register the correct
GitHub App user authorization settings and permit S256 PKCE. No OAuth scope is
requested; App permissions remain an administrator responsibility. The server
must be served through the configured HTTPS origin: plain loopback test requests
do not prove browser enforcement of Secure cookies.

All three PostgreSQL URLs provide explicit user/password/database. The parser
accepts only `sslmode=verify-full` and an optional canonical trusted
`sslrootcert` path as URI options; without TLS options it accepts only exact
`localhost`, `127.0.0.1` or `[::1]` hosts for the local test topology. Remote
hosts require `sslmode=verify-full`. Identity configuration refuses to start when
`NODE_TLS_REJECT_UNAUTHORIZED=0`, including for local connections. The runtime never substitutes `DATABASE_URL`, ambient
PG credentials, arbitrary URI options or a migration credential. Distinct URLs
are an early check, not proof of safe grants: checked pools validate actual roles.

The identity credential can read only the needed tenant membership/binding/run
metadata, insert/consume OAuth state, and create/rotate/revoke sessions. It cannot
change membership, role grants, repository/installation authority, session
identity or ciphertext. A separate tenant audit role and global unresolved-denial
role persist authorization decisions. Administrators provision credentials and
complete migrations, including the app-qualified repository binding from 0023 and
identity tables from 0036 and [permission snapshots](permission-snapshot.md)
from 0068. The entry point does not provision them.

## Sign in from the dashboard

Serve the Next.js app and identity API under the same configured HTTPS origin.
Route `/auth/github/callback` and `/tenants/*` to the identity server and
`/dashboard/*` and `/_next/*` to the web server. Preserve Origin, the query,
cookies and the no-store response headers. Keep session routes out of caches.
Apply the [permission snapshot rollout](permission-snapshot.md) before
enabling the web client.

Share `/dashboard/<tenant UUID>` through the organization's onboarding
process. A link identifies where to sign in. It grants no access and the
page never lists tenant IDs supplied by the browser. The sign-in button
submits an empty text/plain form to
`POST /tenants/:tenantId/auth/login?destination=dashboard`. The encrypted
one-use state records that fixed choice. After GitHub login the callback
returns to the validated tenant's dashboard. Ordinary API logins continue
to return to the session endpoint. No return URL is accepted.

The dashboard checks the current session and uses the
[repository snapshot](permission-snapshot.md). **Refresh access** repeats
the lookup with the session's CSRF token. An expired, unavailable or
invalid observation hides the list. The client discards superseded responses,
clears the view when hidden, and checks again on return. A ready response
includes the server time in `servedAtMs`. The browser counts the remaining
lifetime from the start of the request using the shorter of the monotonic
and wall-clock deadlines. It checks on focus, resume and at least once per
second while visible and running, including after a sleep that paused the
monotonic clock. Network time or a forward clock jump can shorten the
display period. A backward clock change cannot extend it.
Sign-out and refresh tell other dashboard tabs to clear their views in
browsers with BroadcastChannel. Loading the dashboard after login triggers a
fresh session check in visible sibling tabs. Messages carry no account data.
The server checks each request independently.

Only one tenant session is active in a browser for a given App. This view
does not enumerate other tenants. Multi-tenant switching remains open
under #632. The separate dashboard preview still uses synthetic data.

## Authentication and authorization

Login uses a random browser-bound, single-use state and S256 verifier. Token
ciphertext is AES-256-GCM with purpose, origin/App, tenant, session and user context.
The encrypted host-only cookie also pins the immutable session UUID and GitHub
user ID before token decryption. Keys remain mounted secrets; the database contains
ciphertext and hashes, never plaintext OAuth tokens or cookie secrets.

Every protected request checks token/session absolute expiry, 30-minute idle
expiry, current GitHub user identity and current tenant membership. Repository
reads require the active app-qualified local installation/repository binding and
live GitHub read permission for the exact repository ID/name. A fresh session
snapshot must include the same repository and installation. Local grants are
rechecked before retrieving at most 50 scoped review metadata rows. Stored
authorization must commit before the handler executes; unavailable persistence
never authorizes a read.

The explicit review-read mapping admits migration-0020 role keys
`platform_operator`, `org_owner_admin`, `repo_admin`, `contributor_reviewer` and
`read_only_observer`, plus the retained legacy keys `owner`, `admin`, `member`.
It does not infer grants from arbitrary `roles.permissions` JSON. `billing_admin`,
`plan_approver` and unknown role keys do not grant review reads. This bounded read
mapping grants neither `review` nor `tech_writer` execution, installation
administration, planner writes or billing mutation.

Local role-grant changes rotate the cookie and CSRF nonce. Concurrent stale
requests and delayed identity/membership denials revoke only their presented
server credential without clearing a newer rotation or login cookie. Logout requires the
configured Origin and a session-bound CSRF nonce and revokes the stored session
before clearing the cookie. GitHub identity failure, expiry or lost membership
fails closed. The session stores the current permission observation for at most
five minutes. Webhook-driven revocation of all sessions and the dashboard tenant
switcher remain separate acceptance work.

GitHub App authorization revocation is not implemented. The mapped-installation
inbox rejects `github_app_authorization` with 503, even if a payload includes an
installation, so queue acceptance cannot be mistaken for ending sessions. A future
app-scoped control path must durably process the event and find every affected
tenant without trusting a payload tenant identifier. It must delete the matching
App/user session rows and their encrypted tokens, handle retries and delayed or
replayed events, and coordinate with in-flight login and session creation. Its
integration test must prove isolation, failure recovery and these race conditions.
Until then, existing sessions rely on the normal identity and expiry checks; a
revocation delivery itself does not remove stored tokens or end all sessions.

## Limits and verification

The service bounds login operations, resolver admission, callback lifetime,
provider response bytes, key/bundle sizes and per-tenant pending/session counts.
An uncooperative timed-out operation retains its slot until it settles. Shutdown
aborts and awaits owned work, closes both audit/session stores and the optional
durable ingress runtime, and emits only fixed startup failure text. Logs and
unmatched/wrong-method responses withhold OAuth query strings; matched identity
routes also suppress request logging.

Unit/controlled-port tests, real loopback provider protocol tests and real owned
PostgreSQL/API integration are distinct evidence. Prepared service tests are not
passing tests. Required hosted checks, current migration catalogs and two fresh
independent final-head reviews are needed before merge. No test proves real user
consent, production TLS/credentials, GitHub App provisioning or complete parent
issue acceptance.

Rollback disables the identity serving entry point and expires cookies. Preserve
append-only audit records. Migration rollback refuses retained session/state data
or new security audit actions rather than deleting durable history. Remove old
keys only after their sessions/state have expired or been explicitly revoked;
key rotation changes the active key while retaining required decryption keys.

### Operator cleanup of expired identity data

Identity rows for a member who never returns require an operator or scheduler to
invoke cleanup; no automatic purge or universal deletion deadline is guaranteed.
For each authorized tenant and configured GitHub App, use its canonical owned
identity bundle and an explicitly selected tenant UUID. After building the API
and dependencies, run:

```sh
node apps/api/dist/identity-cleanup.js --configuration /absolute/private/identity.json --tenant TENANT_UUID --limit 100
```

This uses the bundle's existing restricted identity credential, not an owner,
migration, or cross-tenant credential. Authorize the scheduler to access that
private bundle and tenant before invoking it; never put credentials in arguments
or logs. Each invocation has a maximum of 100 session rows and 100 state rows,
uses the database clock to select expired or 30-minute-idle sessions and expired
states, and emits only JSON counts. A one-second lock timeout makes contention fail for a later retry. Repeat
bounded calls according to the operator's retention policy, including after zero
counts, to catch rows that become eligible later or were handled concurrently. Failure reports only a
generic error; retry is safe. The database transaction has its existing four
second timeout and the call has a five second abort deadline; pool close and
process shutdown do not have an independently guaranteed deadline. The operator
should monitor failures and arrange a later retry. Cleanup does not touch audit
history or other tenants or apps and does not affect unexpired active rows.
