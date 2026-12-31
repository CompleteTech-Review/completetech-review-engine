# Paginated Specialists request isolation

`evaluateReferencedIssueSpecialistsPages` snapshots the review binding, linked issue associations, item mapping, trusted specialist mapping, routing floor, time limits and page cap before its first page read. Each reader call receives its own copy of the captured Project item ID list, so a reader cannot change which items later pages request or which inventory is accepted. The original abort signal remains live across page reads, preserving cancellation.

Routing happens only after every page has passed identity, cursor and complete inventory checks. A changed caller mapping or floor cannot alter the result while page reads are pending, and a page sequence that reaches the captured cap fails without routing partial observations. The single-read helper is unchanged.

The isolation tests use synthetic page readers and deferred promises. They cover mutations to request arrays and caller routing inputs between reads, the original page cap, and mismatched page identity. They do not establish behavior against live GitHub Projects.
