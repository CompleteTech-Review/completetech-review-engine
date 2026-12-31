# Static ARIA required owned roles

`evaluateAriaRequiredOwnedRoles` checks caller supplied alternatives of required
owned role paths against a bounded normalized accessibility tree. A path is a
sequence of explicit roles connected by resolved ownership edges. For example,
a mapping can allow an `option` directly under a `listbox`, or an `option`
under an owned `group`. Ordinary descendants do not count, and traversal stops
at another mapped composite so its children cannot satisfy the outer composite.

The caller supplies the versioned role mapping, tree root, unique node IDs,
resolved role names, resolved owned child IDs, and a `childrenComplete` flag for
each node. Busy nodes are also caller marked. A confirmed missing alternative
is emitted only if the owner's relevant owned subtree is complete and not busy;
otherwise that omission is left unconfirmed and the result is incomplete.
Dangling ownership, multiple owners, disconnected nodes, cycles, duplicate
alternatives and malformed or over-limit inputs are rejected. Inputs are
bounded to 1,000 mapping entries or nodes and 32 roles per alternative.

Each diagnostic identifies the owning element, the unsatisfied role path, the
mapping's WCAG references and the mapping version. Diagnostics are sorted for
deterministic output. The evidence ceiling is Tier 0 `static_tool`: this checks
only the normalized snapshot and supplied mapping. It does not parse markup,
resolve ownership, observe loading, run a screen reader, verify browser
behavior, validate mapping authority or certify WCAG conformance. The caller
must authenticate and bind the normalized tree, completeness and mapping to
the reviewed input.
