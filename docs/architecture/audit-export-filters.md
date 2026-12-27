# Tenant audit export filters

The server-only `exportTenantAudit` seam accepts optional `actorId`, `action` and
`repositoryId` alongside `from` and `to`. Actor is an exact actor ID, not a login;
action is the exact stored action. Their syntax follows `TenantAuditQuery` and both
are passed to the reader on every page. Repository IDs use the retained resource ID
syntax. A repository matches only when the same event has resource type `repository`
and an exactly equal resource ID. Scope, details, and other events do not identify a
repository. All supplied filters combine with AND and are rechecked on returned rows.
Malformed filters reject before reading.

The time interval remains half-open, and filtering precedes the output limit. The
scan limit counts returned rows, including nonmatches; the underlying reader may
already have restricted its pages by actor and action. The existing complete,
truncated and unavailable semantics and administrator requirement remain in effect.
The export still omits details, is not a snapshot, and provides no route or grant;
see [offline tenant audit export](audit-export.md) for the trust and retention limits.
