# PipelineGuard paged Actions history observations

`readPipelineRunHistoryPages` is an internal adapter for a caller that already
has normalized, authorized Actions run attempt records. It accepts pages with an
explicit repository/head scope, opaque continuation cursor, and completeness
flag, then delegates validation, attempt ordering, deduplication, and projection
to `projectPipelineRunHistory`.

Each page's scope must exactly match the requested repository and head. The
adapter copies the page array and each record before it asks the reader for the
next page, so readers may reuse their result buffers safely. Records from an
older head in a correctly bound page remain subject to the existing projector's
old-head exclusion and count.

The adapter stops with `truncated: true` when a page omits an explicit final
confirmation, a read fails, or a continuation cursor repeats. Such observations
project as incomplete and cannot be represented as completed history. The
existing 500-record bound applies across all pages. Contradictory duplicate
attempts still fail with `conflicting_duplicate`.

This adapter performs no Actions requests, workflow execution, raw-log reads,
publication, or promotion to reproduced evidence. It is internal and is not
exported from the package entry point.
