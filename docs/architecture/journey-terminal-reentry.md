# JourneyWise terminal reentry

`compareJourneyTerminalReentry` compares caller-normalized journey graphs across
two revisions. For each completed submission in a matching complete flow, it
searches for a path from that completion back to a completed edge with the same
stable operation and action identities. A finding includes the shortest
deterministic edge witness and is emitted only when that completion had no such
path in the previous revision.

Edges identify their operation, action, status (`completed` or `pending`), and
whether they represent a submission. Pending edges can be traversed as journey
steps but never count as a completed submission or the repeat target. Edges
marked `newSession` end a search, so a
repeat after an explicit session reset is not attributed to the earlier
completion. Search uses sorted edge IDs and breadth-first traversal; cycles
terminate through visited-state tracking. Separate operation IDs keep same-label
actions distinct.

Only matching flows marked complete are compared. Incomplete or ambiguous
inventories, missing flows and dangling-edge routes are inconclusive. Inputs are
bounded to 1,000 flows, 10,000 states and 20,000 edges per revision; IDs are
bounded ASCII identifiers. Invalid normalized inputs throw
`invalid normalized input`. This internal helper has no I/O. Its
`model_inferred` evidence describes only caller-supplied graph comparison: it
does not execute a browser journey, authenticate graph provenance, or establish
that a declared session boundary matches runtime behavior.
