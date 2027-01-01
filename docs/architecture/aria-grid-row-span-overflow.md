# ARIA grid row and column span overflow delta

`evaluateAriaGridRowSpanOverflow` is an internal, bounded offline comparator in
`@ctr/evidence`. It builds on `evaluateAriaGridCoordinateRanges` to detect
retained cells in retained ARIA grids that newly span beyond a declared row or
column total after a span edit, while suppressing duplicate generic coordinate
range diagnostics for those attributed cells.

## Input contract

Callers supply:

- **Execution provenance** (`AriaExecutionProvenance`): `status: 'executed'`,
  `tool`, and exact `toolVersion`. The `executed` marker is an assertion, not
  proof; the caller must authenticate execution for both snapshots.
- **Rule mapping** (`{ version, rules }`): caller-supplied versioned mapping
  validated and applied via `mapAriaRuleEvidence`. Unmapped rules stay
  explicitly `unmapped` with empty `wcag` and no `findingType`.
- **Two normalized snapshots** (`before` and `after`), each containing:
  - `grids` (`AriaGridDimensions[]`, up to 1,000 per snapshot): unique valid
    grid IDs with positive safe-integer `rowCount` and `columnCount`, or `-1`
    when a total is unknown or dynamic.
  - `observations` (`AriaGridSpanCellObservation[]`, up to 1,000 per snapshot):
    each extends `AriaGridCellObservation` with a required valid `cellId`
    unique within its non-null `gridId`. Coordinates (`rowIndex`,
    `columnIndex`) and spans (`rowSpan`, `columnSpan`) are optional positive
    one-based safe integers; omitted spans mean `1`. Any resolved inclusive end
    (`index + (span ?? 1) - 1`) must remain a safe integer.
- **Head-side changed lines** (`changedFiles: ChangedFile[]`): validated once
  via `indexChangedLines` and applied to `after` observations after normalizing
  repository-relative paths.

All inputs are snapshotted once before evaluation so accessor-backed entries
cannot drift across validation and comparison. Invalid normalized inputs,
duplicate grid IDs, duplicate `(gridId, cellId)` entries within a snapshot,
unknown non-null `gridId` references, invalid span values (zero, negative,
fractional, non-finite, non-numeric, or unsafe inclusive ends), and sparse
array holes reject the call with a fixed error (`invalid normalized input`)
without echoing raw values.

## Coordinate preservation and attribution rules

The comparator preserves the coordinate rules of
`evaluateAriaGridCoordinateRanges` by validating both snapshots against it and
evaluating inclusive span ends without arithmetic wrapping
(`(span - 1) > (declaredExtent - index)`).

A span-edit overflow finding (`kind: 'span_edit_overflow'`) is emitted for an
`after` observation on a changed line only when all of the following hold:

1. **Retained grid with unchanged dimensions**: `gridId` is non-null, exists in
   both snapshots, and has identical `rowCount` and `columnCount` in `before`
   and `after`.
2. **Retained cell with unchanged origin**: `(gridId, cellId)` exists in both
   snapshots and has identical `rowIndex` and `columnIndex` in `before` and
   `after`. Pairing by `(gridId, cellId)` remains stable when cells are
   reordered in markup or input arrays and keeps nested grids isolated even
   when inner and outer grids reuse `cellId` values or coordinates.
3. **Newly overflowing span edit on a known axis**: on `row` and/or `column`,
   the declared extent is known (`!== -1`), the origin index on that axis is
   defined, the effective span changed (`(afterSpan ?? 1) !== (beforeSpan ?? 1)`),
   the baseline span fit within the declared extent, and the updated span now
   exceeds it.

Each attributed finding reports the affected `axis` (`'row' | 'column'`),
`gridId`, `cellId`, `originIndex`, `previousSpan`, `currentSpan`,
`declaredExtent`, and `lastOccupiedIndex`, alongside the rule mapping and Tier 0
`static_tool` provenance returned by `mapAriaRuleEvidence`. Findings are sorted
deterministically by location, grid ID, cell ID, axis (`row` before `column`),
and rule.

## Deduplication of generic coordinate findings

Cells attributed to at least one span-edit overflow are excluded from
`genericDiagnostics` (and counted in `suppressedGenericCount`) so callers do
not receive both a span-edit overflow finding and a duplicate generic
coordinate-range finding for the same cell. Non-attributed overflowing cells on
changed lines — such as cells whose origin moved, cells in grids whose
dimensions changed, pre-existing overflows, newly added cells or grids, or
cells moved across grids — remain in `genericDiagnostics` from
`evaluateAriaGridCoordinateRanges`.

## Virtualized grids and limitations

- Virtualized grids with sparse rendered rows are checked only against declared
  `rowCount` and `columnCount`, never against the count of supplied
  observations. Unavailable totals must be represented as `-1`, which yields no
  overflow claim on that axis and increments `inconclusive`.
- Evidence is capped at Tier 0 `static_tool` (`evidenceCeiling: 'static_tool'`).
  This offline module does not inspect a DOM, run a linter or browser, infer
  keyboard navigation or screen reader announcements, or establish WCAG
  conformance.
- When a single cell has a newly introduced span overflow on one axis and a
  pre-existing generic overflow on the other axis, suppressing the cell-level
  generic diagnostic avoids duplicate cell findings because
  `evaluateAriaGridCoordinateRanges` reports per-cell rather than per-axis
  diagnostics.
- The caller remains responsible for authenticating tool execution and binding
  `before`, `after`, `mappings`, and `changedFiles` to the reviewed revisions.
  No shared package exports, agent manifests, or sandbox wiring are changed.
