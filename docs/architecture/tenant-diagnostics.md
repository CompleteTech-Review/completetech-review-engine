# Tenant diagnostic projection

`projectTenantDiagnostics` in `@ctr/observability` projects an in-memory list of
already attributed event summaries for one exact tenant and a bounded, half-open
`[start, end)` interval. Bounds and event timestamps must be canonical UTC ISO
strings with milliseconds; invalid filters throw a fixed error and events with
invalid timestamps or unknown classifications are omitted. Output retains input
order and does not mutate input.

The allowlist retains classification, timestamp, and an explicit link: webhook
delivery and redelivery need both app ID and delivery ID; review failures and
secret-access events can carry a run ID. Missing or malformed link components yield
`unavailable`, even if another event has a matching actor, time, or partial ID.
Identical delivery IDs in different apps are distinct. No payload, credential,
exception, actor, or other input field is copied. Identifiers are bounded opaque
ASCII references; syntax checks do not establish provenance or detect credentials
placed in an identifier field. Callers must provide trusted, non-secret identifiers
and already verified tenant attribution. Unattributed events cannot be assigned to a
tenant and are omitted, while events with known tenant but incomplete operation
attribution remain visible with an unavailable link.

This is a local projection, not an authorization boundary, collector, storage system,
or dashboard query. The caller must authorize access and obtain appropriately scoped,
trusted summaries. No completeness, live collection, or deployed isolation is claimed.
The issue's universal link criterion remains open for events lacking attribution;
filtering is demonstrated only for supplied summaries.
