# Reconciler verified change receipts

The offline dependent-item mirror reconciler returns a `changes` list for a
verified run. Entries preserve planner operation order and record the affected
field (or `labels`), bounded target identity, and value observed by the complete
readback. The existing top-level `field` and `result` remain the final verified
operation for callers that use the earlier summary shape. A no-write aligned
receipt carries an empty `changes` list and retains its complete state summary.

Each entry is appended only after the injected write returns and the affected
field or complete label set matches readback. A lost acknowledgment, incomplete
readback, or mismatch stops the sequence and withholds the receipt, including
entries verified earlier in that attempt. A retry uses fresh supplied
observations; already converged fields and labels therefore produce no new
write, while remaining differences can be written and verified.

Receipt text and identity values use the existing 160-character bound, label
results use the existing 32-label bound, and the ordered change list is capped
at 32 entries. Every proposed write still passes through the existing
`evaluate_write_scope` guard. This remains an offline adapter: it does not
perform live reads or writes, establish transport guarantees, or change
readiness rules.

The unit tests cover a blocker closure changing fields and labels, preservation
of a recognized human Status, a mid-sequence incomplete readback followed by a
retry of only remaining differences, and aligned no-write receipts.
