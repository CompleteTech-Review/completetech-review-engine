# Planner Project item pages

`readPlannerProjectItemPages` reads a caller selected Project and repository through an injected source. Each normalized page repeats both identities. The reader follows cursors to a final page within the configured bound and returns no membership result when a page is missing, malformed, cancelled, or inconsistent.

The caller provides verified repository and issue number pairs. The reader maps matching Project items to item IDs, reports planned issues absent from the complete inventory, and keeps items outside the roster in `unrelated`. Repeated identical item rows are tolerated; a Project item ID bound to different issue identities or an issue bound to different item IDs is rejected. Page rows are copied as they arrive so mutable source buffers cannot alter the result.

This is an offline readback contract only. The injected source owns transport, authentication, authorization, and normalization of external Project item content. This reader performs no GraphQL requests or remote writes and does not establish live GitHub visibility, freshness, or authorization.
