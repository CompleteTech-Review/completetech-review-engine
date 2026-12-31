# Paged view repair readback

`scripts/reconciler_paged_view_repair.py` composes `collect_view_pages` with
`repair_view_setting` for an offline, narrowly authorized setting repair. Its
injected page reader receives an observation identifier and cursor, and the
apply callback receives only the project, view, field, expected prior value,
and approved new value selected by the existing repair logic.

Callers provide distinct trusted identifiers and explicit capture times for
the pre-write and read-back observations. The adapter attaches those times
verbatim to the collected inventories; it does not create timestamps. Every
page must pass the collector's project, observation, cursor, schema, and limit
checks. An incomplete initial collection is rejected before the apply callback
can run. After at most one apply, the existing repair comparator verifies the
authorized field and the canonical inventory snapshot verifies preservation of
all other views and managed or unmanaged settings. Page order may differ in
the read-back.

Partial or conflicting bindings, stale captures, ambiguous view names, failed
confirmation, or concurrent unrelated edits cannot produce a verified receipt.
The adapter has no GitHub access, sync CLI integration, registry edits, or
server-side snapshot/atomicity guarantee. Live transport qualification remains
open.
