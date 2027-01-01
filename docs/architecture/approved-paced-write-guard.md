# Approved paced write guard

`driveApprovedProjectPartialWriteReceipt` is an internal, offline composition of
an acknowledged approval and `driveProjectPartialWriteReceipt`. Before doing any
work, it requires an explicit acknowledged approval whose repository, session,
version and draft digest exactly match the requested binding, and whose ordered
diff entries match in key, digest, action and existing object ID. Version is part
of the comparison, so an older approval with a repeated digest cannot authorize a
new draft. A missing, unacknowledged or mismatched approval produces a projected
receipt without invoking any ports.

For a write approval, the helper reads the current binding before starting, after
each pacing wait and immediately before each write. A failed or changed current
binding stops the run. If a change races the final check, the write is not
dispatched; a persisted `begin_write` remains available for later readback. The
underlying driver retains its existing recovery and readback behavior, including
preserving supplied evidence and leaving uncertain work unresolved. A retry bound
to another version needs an approval for that exact version and diff.

A `dry_run` approval returns the receipt projection from supplied evidence and
does not call the clock, current-binding reader, evidence persistence or write
ports. The approval and this helper are not exposed through the planner package
barrel, do not alter the CLI or `plannerWrites`, and do not connect to production
transports. Tests use recording ports only. Live authorization freshness,
durability, concurrency across callers, and production write/readback integration
remain caller and owner responsibilities.
