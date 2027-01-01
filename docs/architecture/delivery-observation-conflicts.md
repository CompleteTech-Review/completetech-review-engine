# Contradictory delivery listing rows

Each bounded listing is checked independently per app and delivery ID before
observations reach the sink or the sweep. If rows for one identity disagree on
status code, delivery time, or redelivery flag, the entire identity is ambiguous
for that listing. No row for it is recorded, included in unsuccessful delivery
work, read from history, alerted, or redriven. Other identities and the other app
continue normally. A later listing is evaluated from its own evidence and can
recover the identity when its rows are consistent.

Accounting remains based on returned rows where it was already row based:
`observed` includes every returned row, while `recorded` counts successful sink
calls for usable rows. Identical repeated rows remain usable and are each sent to
the sink; repeated unsuccessful rows continue to deduplicate to one delivery in
the sweep. `ambiguous` counts distinct excluded IDs per app listing. The sweep
adds this count to `unavailableWork`, so ambiguity is visible even though those
IDs do not contribute to `observedFailures`. A truncated listing still contributes
one unavailable-work unit for incomplete coverage, in addition to one per
ambiguous identity. Truncation does not change the conflict rule for returned
rows.

The legacy array reader and the completeness-aware reader share this check. The
array reader cannot report truncation; the completeness-aware reader retains its
existing read status. REST access and redrive backoff policy are unchanged.
