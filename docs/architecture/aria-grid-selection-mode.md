# Static ARIA grid selection mode comparison

`evaluateAriaGridSelectionMode` compares caller-normalized `grid` and `treegrid`
snapshots when `aria-multiselectable` changes from explicit `true` to `false`.
It reports a regression when more than one item of the same kind remains selected
in both snapshots and the changed mode is on a changed source line. Row and cell
selections are evaluated separately, so a selected row and a selected cell never
form a combined conflict. The stable item IDs must identify peers within a stable
`(documentId, gridId)` identity.

## Ownership and uncertainty

The caller marks each grid's selection ownership complete only after assigning all
selection-bearing rows and cells to their nearest owning grid. Nested grids are
represented by their own stable grid identities and their items are counted only
for that owner. Missing grid owners, duplicate grid or item identities, incomplete
ownership, and unknown dynamic selection states are reported as incomplete or
inconclusive and cannot produce a regression diagnostic. A conflict already
present with single-selection mode on the base snapshot is labeled `preexisting`.

Findings use the caller's existing ARIA rule mapping and executed tool provenance.
The evidence ceiling is Tier 0 `static_tool`; changed-line attribution is based on
the supplied diff ranges. The comparison does not extract a DOM, run browser or
assistive-technology tools, verify mapping authority, or infer keyboard behavior.
It does not establish runtime selection behavior or full WCAG conformance.
