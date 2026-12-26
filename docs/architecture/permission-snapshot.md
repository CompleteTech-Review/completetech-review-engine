# Read-only permission snapshot

This value contract is part of #285 (`CTR-E03-F05-T02`). The API and dashboard
can share it through `@ctr/core`.

Each snapshot belongs to one tenant, authenticated session, GitHub user, app
namespace and GitHub App ID. A ready snapshot contains the local repository and
installation UUID pairs from the server's observation. It has at most one
installation binding per repository in that app scope. Its timestamps use Unix
milliseconds, with the observation time inclusive and expiry exclusive. An
unavailable snapshot carries the scope alone. A ready snapshot may contain an
empty list when the observation succeeds and finds no repositories.

Parse the current server-resolved value with `PermissionSnapshotSchema`. The
schema copies and freezes the scope, repository pairs, list and snapshot. A
refresh publishes a new value. Treat a missing or invalid observation as
unavailable. On refresh failure the producer must publish unavailable for that
scope instead of serving a prior observation. Pass the current snapshot, an
independently verified scope and the server's current time to
`permissionSnapshotRepositories`. Use the returned pairs to limit the read
query. An empty result means there are no readable pairs. Keep the existing
authentication, membership, app binding and query authorization checks in place.

## Refresh and expiry

On 24 December 2026 the owner selected a five-minute limit, refresh at
login and on demand, and an empty view on failure. The
[identity service](github-user-sessions.md) uses the signed-in user's
[GitHub App installations and repositories](https://docs.github.com/en/rest/apps/installations).
It intersects active installations for the configured App and repositories
with pull access with the tenant's current membership, role, organization,
installation bindings and unarchived repositories. Both GitHub IDs and the
repository name must match. An observation grants no write or billing authority.

The optional login lookup has until seven seconds from callback entry. The
final second of the eight-second deadline is reserved for completing sign-in.
If the lookup runs out of time or its sixteen slots are occupied, the new
session starts without a list. Users can request another observation on demand.

The database stores a random refresh ID and the start time on the session
before the repository lookup. Starting a refresh clears the old result. Only
the current ID can complete, once, before the five-minute limit. Rotation of
the session secret or a change to the privilege fingerprint clears the
observation. Logout removes the session. A failed or incomplete enumeration
leaves no repository list. The client requests up to 100 items per page with
a limit of ten pages per collection and at most 100 local installation IDs.
The local candidate list is limited to 1,000 repositories. Over-limit results
are unavailable. The dashboard must clear its prior view on an error or expiry.

If the authenticated refresh cannot confirm its first database write, the
response also sets a unique Secure, HttpOnly, five-minute denial cookie for
the current session. A browser returning it cannot display repositories or
read reviews, even through another worker. The marker also blocks competing
results that may have been in flight at failure. A subsequent authenticated
refresh can retire only markers that came with its request. A delayed failure
can therefore require an extra refresh. This fallback depends on delivery and
retention of the response cookie. An unreachable database cannot persist a
revocation. Requests that never authenticate or reach the server cannot start
a refresh. Clients must keep results hidden after network errors.

Use the following routes with the existing session cookie on the configured
HTTPS origin. Both responses carry `Cache-Control: no-store`.

- `GET /tenants/:tenantId/auth/repositories` returns the current observation.
  A ready response includes `observedAtMs`, `expiresAtMs` and a list of
  `repositoryId` and `fullName` pairs. An unavailable response carries an
  empty list. An empty ready response means the user has no eligible repositories.
- `POST /tenants/:tenantId/auth/repositories/refresh` requests a new observation.
  Send the same origin and the current session's `x-ctr-csrf` value. The
  response has the same shape. Never reuse a previous successful response
  after the latest request has failed.

Repository review reads retain their independent live GitHub check. A ready
snapshot for one tenant cannot establish eligibility for another tenant.
The dashboard tenant switcher remains tracked under #632. The current value
contains repository bindings for exactly one tenant; it is not a list of tenant
memberships and cannot authorize a switch. The identity cookie and database
session are also bound to that tenant. The identity service test exercises a
ready snapshot against another tenant's read and refresh routes: both are denied
and the attempted refresh leaves the original snapshot intact. This is boundary
evidence, not a tenant switcher. A switcher still needs a separately authorized
cross-tenant eligibility source and a server-side transition that checks the
target's current membership and permissions without weakening tenant isolation.

## Rollout and rollback

Apply migration 0068 before starting the updated identity server. Stop old
identity workers before granting the configured identity role column-level
`UPDATE` on `identity_sessions.permission_refresh_id`, `permission_observed_at`
and `permission_repositories`. Older workers reject these additional grants.
Keep the existing session column grants and role restrictions. Existing sessions
start with the observation unavailable until the next refresh or login.

For rollback, drain the new workers, revoke only those three new column grants
and restore the prior server. Migration 0068's inverse removes the derived
cache, retaining the sessions and their existing access controls.
