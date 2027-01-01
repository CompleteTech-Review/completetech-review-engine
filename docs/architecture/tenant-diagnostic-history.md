# Tenant diagnostic history

`projectTenantDiagnosticHistory` in `@ctr/observability` builds a bounded history
from already attributed summaries projected by `projectTenantDiagnostics`. The
caller supplies the authorized tenant, a canonical UTC half-open `[start, end)`
window, and whether the source inventory is `complete` or `partial`. Partial
inventory is returned as `coverage: "partial"`; it does not imply that omitted
events are absent.

Delivery and redelivery occurrences are grouped only when both app ID and delivery
ID are present, using that complete pair as the key. Review failure and secret
access occurrences are grouped only by their exact run ID. Each occurrence is
retained with its classification and timestamp, ordered chronologically; input
order breaks ties, so equal-time attempts remain separate. No delivery-to-run
relationship is inferred. Missing or malformed references are kept individually
under `uncorrelated`.

The result contains only tenant/window metadata, coverage, references, event kinds,
and timestamps. Extra source properties such as payloads, credentials, actors, and
exception details are not serialized. This is an in-memory projection, not an
authorization boundary, collector, storage system, or endpoint. Callers must
authorize the tenant and provide trusted tenant attribution, non-secret identifiers,
and an accurate inventory coverage value.
