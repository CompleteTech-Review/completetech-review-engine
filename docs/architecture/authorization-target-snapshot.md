# Authorization target snapshot binding

During asynchronous permission resolution, `registerAuthorization` in
`apps/api/src/authorization.ts` binds both the authorization decision and its
audit record to a single immutable snapshot of the request target.

## What is captured

For a `protected` route, before awaiting `options.resolve`, the middleware
reads each field once and validates it:

- `action` — must be one of the existing protected actions (`review`,
  `tech_writer`, `review_read`, `workflow_validate`, `session`)
- `tenantId` — must be a lowercase UUID string
- `scope` — must be `'tenant'` or `'repository'`
- `headSha` — optional; when present, must be a 40-character lowercase hex
  string

The validated values are stored in a frozen object (`target`) before invoking
the resolver. If any value is missing or malformed, the request fails closed
with `503` before the resolver or audit store is called. Checking `typeof`
before regex tests also avoids coercing non-string objects via `toString()`.

## How the snapshot is used

After `options.resolve` settles, the middleware never re-reads the caller's
route config or target object:

- **Unauthenticated denial**: `audit.writeSecurity` records `target.action` and
  `target.scope` with `actor: { status: 'unresolved' }` and
  `reason: 'unauthenticated'`.
- **Tenant match check**: `sameTenant` compares `principal.tenantId` against
  `target.tenantId`. Mutating the caller's target object while resolving cannot
  turn a tenant mismatch into an allow.
- **Grant check**: `allowed` checks `sameTenant` and
  `principal.actions.includes(target.action)`.
- **Tenant audit record**: `audit.writeTenant` records `target.action`,
  `target.scope`, and—only when `sameTenant` is true and `target.headSha` was
  present in the original snapshot—`headSha: target.headSha`. Cross-tenant
  denials always omit `headSha`.

Public and webhook exemptions, the 5-second deadline, the 128-concurrent-decision
bound, the grant vocabulary, and the separation between tenant and security
audit stores are unchanged.
