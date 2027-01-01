# ARIA listbox selection

`evaluateAriaListboxSelection` checks bounded, caller-normalized listbox and
option inventories. Each listbox supplies a tree scope, known or unknown
multiselect semantics, inventory completeness and dynamic status. Each option
supplies its effective owner after any optgroup ownership resolution, its tree
scope, selected state and source location. The module does not infer roles,
ownership, state or browser behavior and does not execute a browser or checker.

Only two distinct selected options with explicit ownership by the same known
single-select listbox produce a diagnostic. Listbox IDs and option IDs are
scoped by tree scope, so repeated IDs in separate scopes remain independent.
Duplicate rows for the same scoped option collapse when all decision-bearing
fields and the source location agree; conflicting rows are uncertain. Focus and
active descendant are accepted as separate observations and never count as
selection.

Unresolved ownership or selection, unknown multiselect semantics, incomplete or
dynamic inventories, and conflicting option rows are returned as uncertainty.
The result is incomplete whenever uncertainty exists. Inputs are bounded to
1,000 listboxes and 1,000 options; malformed input rejects the call with a fixed
error. Diagnostics carry Tier 0 `static_tool` evidence only. They do not claim
browser execution, conformance or a full accessibility audit. Callers must
normalize and bind ownership, state, locations and inventory completeness to
the same reviewed snapshot.

This internal helper does not add a shared package export or integrate the
blocked AccessFirst sandbox and pinned-tool baseline. Those remain dependent on
the upstream sandbox and normalizer work described by issue #499.
