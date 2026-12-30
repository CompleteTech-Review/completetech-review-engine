# PipelineGuard paged history budget

`readPipelineRunHistoryPages` bounds both accumulated records and reader calls.
The adapter accepts at most 500 records across pages and makes at most 100 page
reads, counting the initial read. This prevents a reader that returns empty pages
with ever changing cursors from running without limit.

Before copying a page's records, the adapter checks its length against the
remaining record capacity. An oversized page fails with `size_limit` without
traversing or copying its records. Pages within capacity are still snapshotted
before the next reader call, preserving support for readers that reuse buffers.

If the 100th page explicitly confirms completion with `complete: true` and a
null continuation cursor, the projection can remain complete. If that page
reports a continuation, the adapter stops, preserves all records collected so
far, and marks the projection truncated. Empty pages count toward the same
budget. Reader failures and repeated or missing continuation cursors retain
their existing incomplete projection behavior. Scope checks, duplicate handling,
and reader failure semantics are unchanged.

This remains an offline adapter over caller-supplied normalized pages. It makes
no Actions requests and does not change evidence levels.
