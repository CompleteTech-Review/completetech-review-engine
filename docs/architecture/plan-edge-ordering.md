# Offline directed edge planning

`planEdgeOrdering` prepares missing sub-issue and blocked-by links without remote
calls or object digest comparison. The caller supplies the approved edges as
stable `issue:` keys and a one-to-one mapping to verified issue IDs. Keys are
case-sensitive and their suffix whitespace is significant, as in the object
diff. IDs must be nonempty and have no surrounding whitespace. Sub-issue edges
point from parent to child; blocked-by edges point from the blocked issue to its
blocker. Observed edges use IDs and the same directions. Unrelated issue IDs may
appear in the inventory without a key mapping.

The caller supplies the repository binding and asserts `complete: true` for an
inventory containing all relevant directed links, including customer links that
can participate in a cycle or parent conflict. Approval, mapping provenance,
repository binding, completeness and freshness cannot be verified here. Duplicate
identities or duplicate edges within either input, malformed edges, missing
proposed endpoints, self-links, multiple parents and cycles are rejected before a
batch is returned. Each edge kind has its own graph; mixed-kind paths do not
constitute a cycle. The combined existing and proposed graphs are checked, even
when the conflicting edges involve unrelated issues. An observed approved link
is suppressed; unrelated links are never removed. Missing links are sorted by
kind, then source key, then target key, using code-unit order. An empty plan and
a fully observed retry yield an empty batch. Neither input is changed.

This is a calculation, not an authorization gate, a remote writer, or a readback
receipt. It does not create issues or labels, use force, verify live service
semantics or guarantee safety against changes after the snapshot. A future writer
must establish exact-draft approval, verify identities and complete inventory,
revalidate concurrent changes, perform authorized writes and read back results in
accordance with [ADR 0005](../adr/0005-tech-writer-delivery.md). The existing
object diff already classifies keys by digest; it did not prepare or validate
these edge operations. Label creation and the issue's end-to-end idempotency and
readback acceptance remain outside this offline slice.
