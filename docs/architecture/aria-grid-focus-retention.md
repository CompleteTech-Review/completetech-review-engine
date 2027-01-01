# ARIA grid active-descendant retention

`evaluateAriaGridFocusRetention` compares caller-normalized active-descendant
references before and after a grid row change. The caller supplies grid and cell
identities, a resolved reference for each side, current cell ownership, normalized
exposure (including ancestor visibility), and whether the current row inventory
is complete. Cell identifiers are scoped to their grid, so an identical local ID
in another grid does not take ownership of the active cell.

The active reference must remain in its original grid and resolve to an exposed
cell. An exposed relocation to another cell in that same grid is valid. A missing
target is reported only when the row inventory is complete; partial virtualized
inventories are inconclusive. Unresolved ownership or duplicate ownership is also
inconclusive. A resolved target in a different grid and a hidden target are
failures. Only failures on changed lines are mapped, through the existing
`mapAriaRuleEvidence` mapper and caller-supplied tool/version/rule provenance.
Unmapped rules remain explicitly unmapped.

This is static evidence over normalized observations, capped at Tier 0
`static_tool`. It does not inspect a DOM, run a browser or checker, infer keyboard
behavior, establish screen-reader behavior, or introduce WCAG mappings. The
caller must authenticate the execution and bind observations, mapping, and
changed lines to the same reviewed snapshot. No shared package export is added.
