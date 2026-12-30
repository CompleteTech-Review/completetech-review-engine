# ARIA describedby regression comparison

`compareAriaDescribedbyRegressions` compares two caller-normalized snapshots in
`@ctr/evidence`. Callers provide stable pair keys for controls and description
nodes, locations, tree scopes, IDs, and `aria-describedby` values. ID resolution
is local to a tree scope and requires exactly one matching node. The comparison
uses paired description identities as the effective association, so token order
and an ID rename on the same paired node do not create a regression.

A diagnostic requires a complete, non-dynamic inventory on both sides and a
previously nonempty set of uniquely resolved descriptions. It reports each
previously associated node that is absent from the new association set, including
when another uniquely resolved node replaces it. Empty references do not create
losses. Ambiguous or unresolved references make that control inconclusive and are
omitted. Labels are not inspected.

Diagnostics are retained when the control's head location or a currently
associated description node is on a caller-supplied changed line. Input nodes,
reference tokens, aggregate text, and changed lines are bounded; malformed input
is rejected and output ordering is deterministic. The API does not parse markup,
run a browser, calculate an accessible name or accessibility tree, establish
pairing correctness, or make WCAG claims. Snapshot completeness, identity pairing,
and source locations remain caller evidence and must be established independently.
