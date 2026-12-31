# Internal planning scope download

`registerPlanningScopeRoute` adds one GET route to a Fastify instance after
[`registerAuthorization`](authorization-boundary.md). Only the offline tests register it.
The ordinary API and identity service expose no new endpoint.

```http
GET /tenants/:tenantId/repositories/:repositoryId/planning-sessions/:sessionId/scope?version=1
```

The path uses local UUIDs. The only query parameter is a single positive decimal
draft version in the PostgreSQL integer range, without leading zeros. There is no
default to the latest draft. The path session identifies a planning session.
The authenticated login has its own session ID.

## Access and approval

1. The shared hook checks the `session` grant for the requested tenant and repository
   scope. The handler requires the verified user principal after the audit commits.
2. `currentAccess` must obtain the current login, Planner App identity and active
   installation for this repository from trusted server state. It must independently
   supply the current [permission snapshot](permission-snapshot.md) and return null
   for lost access. The route checks the tenant and GitHub user against the principal,
   parses the observation with `PermissionSnapshotSchema` and uses
   `permissionSnapshotRepositories` to require the same login, planner namespace,
   App ID, repository and installation. The five-minute maximum and exclusive expiry apply.
3. `verifyApproval` must establish a current approval for the exact tenant, repository,
   planning session, version, draft ID and content hash independently of the seal.
   Request claims, previews and dry runs cannot establish approval.
4. The [existing renderer](sealed-scope-markdown.md) checks the binding before calling
   `readScope` and compares the retained draft ID, version, session and hash. The route
   checks the snapshot again at the read. It buffers the rendered document, verifies
   approval again and checks the current snapshot immediately before sending.
   A changed binding or observation requires a new request.

The response carries `Cache-Control: private, no-store` even on denial. Success sends
the renderer's exact UTF-8 Markdown and filename as a `text/markdown` attachment with
`nosniff`. The [sealed reader](planner-scope-reader.md) already supported older drafts
and the renderer already escaped untrusted text. The attachment is the sanitized
display of that projection. The content hash covers the stored draft bytes.

Invalid version selectors return 400. Missing approval, lost permission, missing seals
and binding mismatches return the same 403. Port failures return 503. Errors contain
fixed JSON without draft content, exception details or attachment headers.

## Evidence and limits

```sh
pnpm --filter @ctr/api exec vitest run test/planning-scope-route.test.ts test/sealed-scope-markdown.test.ts test/authorization.test.ts --maxWorkers=1
```

Fastify injection uses synthetic identities, observations, approvals and sealed drafts.
It exercises the download portion of #888, #652 and #836. The owner still decides
eligible readers, downloadable fields and sanitization policy. The shared audit covers
the session decision only. Production integration needs operation-specific authorization
and audit, live identity and approval sources, and a tenant-scoped reader with access
enforced at the query. Separate port checks cannot guarantee atomic revocation across
services. See [ADR 0005](../adr/0005-tech-writer-delivery.md) and
[ADR 0010](../adr/0010-enforced-tenant-database-sessions.md).

This adds no grants, GitHub writes, general session detail response or dashboard wiring.
Rollback consists of omitting the registration. No stored data changes.
