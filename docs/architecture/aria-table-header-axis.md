# ARIA table header-axis comparator

`compareAriaTableHeaderAxis` is a bounded, internal, offline helper in
`@ctr/evidence`. It compares two caller-normalized simple-table snapshots
(`before` and `after`) and reports newly inconsistent `headers` associations
where a header reference still resolves to a real header cell in the same table
but no longer overlaps that header's declared axis.

## Supported subset

Each snapshot contains explicit tables (`id`, `location`, `complete`, `cells`).
Each cell declares:

- `id`: local identity unique within its table (the same local ID may repeat in
  separate tables),
- `kind`: `'header'` or `'data'`,
- `location`: repository-relative source path, 1-based `line`, and optional
  1-based `column`,
- `row`, `column`, `rowSpan`, `columnSpan`: explicit positive safe integers,
- `scope`: optional `'col'`, `'row'`, `'colgroup'`, or `'rowgroup'`,
- `headers`: already-resolved local header cell IDs referenced by this cell.

Overlap checks apply only to complete tables and simple header scopes:

- `scope: 'col'` checks inclusive column-range overlap between header and cell.
- `scope: 'row'` checks inclusive row-range overlap between header and cell.

Range overlap is evaluated with subtraction rather than addition, so valid safe
integers near `Number.MAX_SAFE_INTEGER` cannot overflow.

## Out of scope and separation of concerns

- Complex group scopes (`'colgroup'` and `'rowgroup'`) are outside this subset.
  They are accepted without error, never reported as axis mismatches, and
  counted in `unsupportedScopes`.
- Header cells with omitted `scope` are counted in `unknownScopes`.
- Missing targets and links resolving to `'data'` cells are kept separate from
  general missing-target checks and counted in `unresolvedLinks`.
- Tables with `complete: false` emit no axis-mismatch diagnostics and are
  counted in `incompleteTables`.
- Self-references (`headerId === cellId`) are ignored.
- Duplicate header IDs within one cell's `headers` list are deduplicated.

## Bounds and determinism

Each snapshot is limited to 200 tables, 20,000 cells, 20,000 header links, and
1,000,000 aggregate input characters. Sparse arrays, duplicate table IDs,
duplicate cell IDs within the same table, invalid labels/paths, invalid scopes
or kinds, and non-positive or unsafe integers throw `invalid normalized input`.

Diagnostics are emitted only when `(tableId, cellId, headerId)` is
inconsistent in `after` and was not already inconsistent in `before`. Output is
sorted deterministically by `(tableId, cellId, headerId)`, so reordered tables,
cells, and header lists produce identical results.

## Evidence ceiling

All outputs are capped at `evidenceLevel: 'static_tool'` (Tier 0). This helper
performs no DOM parsing, browser execution, sandbox invocation, policy changes,
or live integration. The caller is responsible for authenticating snapshot
provenance, extraction completeness, and binding both snapshots to the reviewed
change. No shared package export is added.
