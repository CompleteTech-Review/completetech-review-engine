# Raw code and prompt object retention

`runRawContentRetentionPass` is an offline daily-pass primitive for raw code and
prompt objects. A caller supplies the tenant inventory, retention period, UTC
clock, current decision provider, and conditional deletion adapter. The pass has
no scheduler and does not choose a legal retention period. The period must be
provided explicitly and remain subject to privacy owner and legal review; the
open dependency on encrypted per-tenant object storage is also outside this
primitive.

## Eligibility and deletion boundary

Only objects classified as `raw_code` or `prompt` can enter the deletion path.
`normalized_finding` and `protected_history` are retained. Unknown or malformed
classifications and records are retained fail-closed. Age is measured in UTC
elapsed days from the object's creation timestamp, with equality at the exact
configured boundary eligible.

Inventory is requested separately for each tenant. Before removal, the adapter
must match the enumerated tenant, object name, and version and run the supplied
decision callback against the current object as part of the same conditional
delete operation. The decision provider must supply current authorization,
current hold state, and the applicable retention days. Missing authorization,
active holds, changed versions, changed classes, and newly extended retention
block deletion. A production adapter must implement that conditional boundary
atomically with its storage operation; an offline in-memory adapter is not
production deletion authority.

## Retry and reporting

A repeated pass is safe: already removed objects are absent from inventory, and
objects blocked by a hold, changed version, or unavailable decision can be
reconsidered on a later pass. Adapter and inventory exceptions increment
`failed`; the pass continues with other objects. A conditional refusal increments
`retained`, so callers can retry after resolving the hold, authorization, or
version conflict. Reports contain only examined, removed, retained, and failed
counts. They contain no object paths, source excerpts, tenant identifiers, or
error details.

The pass does not copy source into reports or logs. Findings should retain only
the minimal code excerpt required for review, governed by a separate finding
policy. Raw object access expiry and physical removal are distinct: expiring an
access grant prevents retrieval through that grant but does not prove that
object bytes, replicas, or backups have been physically removed. This pass
models conditional removal only; it does not define access expiry or backup
purging.

## Current scope

This implementation provides deterministic offline behavior and tests for day
boundaries, retries, holds, version changes, tenant isolation, and partial
failure. Scheduling and production object-store deletion are not implemented.
The privacy owner must still confirm permitted retention periods, and legal or
compliance owners must confirm applicable retention obligations before any
production policy is activated.
