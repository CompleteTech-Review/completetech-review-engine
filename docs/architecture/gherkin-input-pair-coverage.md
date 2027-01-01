# SpecTrace Gherkin input pair coverage

`analyzeGherkinInputPairCoverage` is a package-private offline helper in
`@ctr/evidence` that detects when a `Scenario Outline` loses distinct ordered
combinations of two caller-selected input columns between two revisions, even
when every individual column value (both marginals) remains present.

## Supported input subset

The caller supplies:

- `before` and `after`: arrays of caller-parsed `GherkinExampleBindingOutline`
  objects for the two revisions.
- `authorizedTargets` and `inventoryComplete`: passed directly to
  `analyzeGherkinExampleBindings`. Extra fields on authorized targets are
  stripped and never emitted. Unauthorized references are ignored. Targets that
  share `{ kind, identifier }` across multiple sources are treated as ambiguous
  and separated from proven losses.
- `outlineMatches`: explicit stable mappings pairing `before` and `after`
  outline locations. Duplicate IDs or duplicate source/target locations are
  rejected.
- `columnPairs`: caller-selected ordered column pairs `[firstColumn, secondColumn]`.
  Self-pairs and duplicate ordered pairs are rejected.

The helper does not parse raw Gherkin feature files and does not execute any
scenario.

## Comparison rules

Both revisions are validated with `analyzeGherkinExampleBindings`, so only
usable rows from non-blocked `Examples` blocks contribute tuples:

- **Distinct ordered tuples across usable blocks**: cells are resolved by
  header name (not position), so harmless header reordering preserves coverage.
  Tuples are ordered (`[a, b]` differs from `[b, a]`), deduplicated within each
  `(outlineMatch, requirement, columnPair)` scope, and unioned across all
  usable `Examples` blocks for that outline and requirement. Coverage restored
  in another block for the same outline and requirement is not reported as lost.
- **Lost combination reporting**: `lost_input_pair` entries emit original
  `before` row and 0-based column index locations (`beforeLocations`) plus
  marginal-retention booleans (`bothMarginalsRetained`, `firstMarginalRetained`,
  `secondMarginalRetained`). Cell contents are never emitted in findings,
  messages, or summaries.
- **Separation of malformed rows and incomplete trace data**:
  - `malformed_rows` (for `ragged_row`) and `binding_blocked` (for
    `empty_examples`, `duplicate_column`, `missing_placeholder_binding`,
    `no_examples`) prevent affected `after` requirements from emitting proven
    `lost_input_pair` diagnostics.
  - `incomplete_trace` marks incomplete inventories (`inventoryComplete: false`),
    missing match targets, unmatched outlines, and ambiguous requirements.
  - `missing_pair_column` marks caller-selected pairs whose columns are absent
    from usable blocks.

## Bounds and determinism

Input collections are bounded by `MAX_ITEMS = 10000`, caller-selected column
pairs by `MAX_COLUMN_PAIRS = 64`, and total `(row × columnPair)` inspections by
`MAX_PAIR_TUPLES = 50000`. Exceeding these limits throws
`Invalid gherkin input pair coverage input`. Outputs are sorted
deterministically by locations and identifiers, never by cell values.

## Evidence level

All outputs remain capped at `model_inferred` and never imply that any scenario
executed, passed, failed, or was verified in CI.
