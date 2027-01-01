# ARIA grid dimension edits

`evaluateAriaGridDimensionEditImpact` compares caller-normalized base and head
snapshots. It covers a count edit on a grid owner when affected cells are on
unchanged lines. For example, a cell in `Rows.tsx` spanning rows 999 and 1000
fits a declared total of 1000. Changing the declaration in `Header.tsx` to 999
produces one diagnostic at the header with the cell's head location in
`cellLocation`. Rendering only rows 1 and 999 gives no information about the
total.

## Inputs and attribution

- Each snapshot has a boolean `complete`, up to 1,000 grids and up to 1,000
  cells. Completeness covers the supplied review scope, including relevant
  unchanged files. If either inventory is incomplete, the result has
  `complete: false` and no diagnostics.
- Each grid supplies its stable ID, declared row and column counts, the
  declaration rule and one source location. The head location must identify
  the edited declaration for the counts under review. The helper cannot
  distinguish separate attribute lines from a generic opening tag location.
- Each [cell observation](aria-grid-coordinate-ranges.md) adds a stable
  `cellId` of up to 128 characters. Pairing uses `(gridId, cellId)` across
  revisions. Duplicate identities, malformed locations, invalid coordinates
  and references to absent grids reject the input, even outside the diff.
  Unresolved ownership, added or removed cells and moves across grids yield
  no attribution. Source line shifts alone preserve identity.
- Only the owner's head start line must match a changed line. A cell whose
  own start line changed stays with the original cell checker. Both indices
  and both spans must be unchanged, with omitted spans interpreted as one.
- Each axis independently needs a resolved index and a smaller known count.
  The inclusive span must fit before and exceed the count after the edit.
  Comparing the span minus one with the count minus the index avoids overflow.
  An unknown total (`-1`) or a pre-existing violation excludes that axis.

The helper validates both inventories with the existing range checker and
uses the actual head diff for attribution. Results sort by grid ID and cell
ID. One diagnostic per affected cell lists the newly exceeded axes in row,
column order with the index, span and both counts.

## Evidence limits

The [ARIA mapper](aria-rule-evidence.md) supplies the diagnostic for the head
owner's rule. Only an exact tool, version and rule match supplies WCAG criteria.
Unmapped rules stay explicit. Evidence is capped at Tier 0 `static_tool`.
Callers must authenticate execution, verify the mapping and stable identities,
and bind both snapshots and the diff to the reviewed revisions. An empty result
does not establish conformance.

This internal comparison runs no checker, browser or sandbox. Package exports,
the manifest and UI are unchanged. Integration owners still need to establish
pinned execution and verify the live evidence handoff.
