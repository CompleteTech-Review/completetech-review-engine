# Offline tenant audit export

`exportTenantAudit` is a server-only seam over the existing `listTenantAuditEvents`
reader. Its caller must establish a current verified tenant administrator context
and bind the reader to a checked tenant database, for example `(tenantId, query) =>
listTenantAuditEvents(database, tenantId, query)`. The context and reader are trusted
server inputs, never request claims. This function does not authenticate users,
look up roles, commit authorization decisions, or register an HTTP route. The
existing middleware has no audit-export grant; the authorization owner must define
and integrate one before exposing the seam. No new database privileges are supplied.

The required UTC millisecond timestamps define a half-open interval `[from, to)`.
Filtering uses each retained record's `occurredAt`, not cursor timestamps. Keyset
pages are read newest first, at most 200 records at a time, with a maximum scan of
10,000 and output of 1,000 (callers may choose smaller limits). `complete` includes
an empty array when no records match. `truncated` returns a bounded partial array;
it can conservatively indicate truncation when the scan limit is reached. `unavailable`
returns no records on reader failure, foreign tenant rows, invalid timestamps or
repeated cursors. Every row on a fetched page is checked for tenant identity and a valid
timestamp before output truncation is applied, so a malformed row after the first excess
match still makes the whole export unavailable. A valid output overflow returns the
requested prefix after the current page has been validated, without reading another page.
Authorization and invalid range/limit errors reject before reading.
There is no caller-supplied cursor or resume token.

Exported fields are `id`, `tenantId`, `actor` (type, id, login), `action`, `scope`,
`resource` (type, id), `headSha`, `requestId`, and `occurredAt`. Raw `details` and
any additional fields are never copied. These identifiers can still be sensitive;
the eventual transport must protect the result. Each page is a separate transaction,
so the result is not a database snapshot: concurrent inserts or retention changes can
make it incomplete. The tenant audit reader excludes the separate global security
audit store. This export is not the encrypted archive required by ADR-0013.
