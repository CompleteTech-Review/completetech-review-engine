# SpecTrace Gherkin outline row collapse

`analyzeGherkinOutlineRowCollapse` is an internal offline helper in
`@ctr/evidence` that detects when different usable `Examples` rows for a traced
`Scenario Outline` expand into the exact same step sequence even though their
input cells differ.

It follows and reuses `analyzeGherkinExampleBindings` from
`gherkin-example-bindings.ts` for input validation, duplicate-column and
missing-binding checks, ragged-row filtering, target authorization projection,
and effective requirement attribution.

## Input assumptions

The caller supplies bounded, already parsed outline structures bound to a single
repository snapshot:

- Each outline has a unique `(path, line, name)` key, unique `Examples` block
  `line` numbers, and unique row `line` numbers within each block.
- Each step carries:
  - `line`, `text`, and `placeholders` (as in `gherkin-example-bindings`).
  - `placeholderSpans`: explicit, non-overlapping UTF-16 code-unit spans
    `{ start, end, name }` whose slice matches `<name>` in `step.text`. The set
    of unique span names must match the set of unique `step.placeholders`.
    Angle brackets outside `placeholderSpans` remain literal and are never
    treated as placeholders.
  - `argumentKind`: `'none' | 'data_table' | 'doc_string' | 'unknown'`. Only
    `'none'` marks a complete text-only step eligible for comparison.
- `authorizedTargets` and `inventoryComplete` are passed directly to
  `analyzeGherkinExampleBindings`. Extra fields on `authorizedTargets` are
  stripped before emitting results.

## Comparison and grouping rules

- Outlines with zero steps are skipped with `reason: 'no_steps'`.
- Outlines where any step has `argumentKind` set to `'data_table'`,
  `'doc_string'`, or `'unknown'` are skipped with
  `reason: 'unsupported_step_argument'` and the sorted affected `stepLines`,
  because unparsed or non-text step arguments could distinguish rows outside
  `step.text`.
- Invalid blocks (`duplicate_column`, `missing_placeholder_binding`,
  `empty_examples`, `no_examples`) and invalid rows (`ragged_row`) are excluded
  by `analyzeGherkinExampleBindings`; valid sibling blocks and rows remain
  eligible.
- Step expansion runs in a single pass over sorted, non-overlapping
  `placeholderSpans`. Substituted cell values are never re-scanned, so values
  containing angle brackets (such as `<b>`) remain literal and cannot trigger
  subsequent placeholder substitutions.
- Expanded step sequences are keyed with `JSON.stringify(expandedSteps)` so
  newlines or other delimiters inside cell values cannot collide across step
  boundaries.
- Rows are grouped by `(path, outlineLine, scenario)`, effective requirement
  scope (`usable.references`, the sorted union of outline and block references),
  and exact expanded step sequence.
- A group is reported only when it contains at least two rows whose canonical
  `(header, value)` cell tuples differ. Literal duplicate rows with identical
  input cells are not reported as row collapse.
- Separate outlines never collapse together, even with identical expanded steps
  and requirements.

## Output and privacy limits

The result contains only `version`, `collapseGroups`, and `skippedOutlines`;
binding diagnostics remain internal.

- Reported collapse groups emit row coordinates only (`path`, `outlineLine`,
  `examplesLine`, `rowLine`, `scenario`, optional `examplesName`), effective
  `references`, and `evidenceLevel: 'model_inferred'`.
- Substituted values, raw cell contents, unused column names or values, and
  expanded step text are never emitted.
- All results are sorted deterministically regardless of input ordering.
- Outputs remain capped at `model_inferred` and never imply that any scenario
  executed, passed, failed, or was verified in CI.

## Bounds and limits

In addition to `gherkin-example-bindings`'s `LIMIT = 10000` collection bounds,
expansion enforces:

- `MAX_SPAN_COUNT = 10000`: total placeholder spans across all outlines.
- `MAX_EXPANDED_STEPS = 10000`: total `(usable row × step)` expansions.
- `MAX_SINGLE_STEP_CHARS = 8192`: maximum UTF-16 length of a single expanded
  step.
- `MAX_EXPANDED_CHARS = 250000`: maximum cumulative UTF-16 length across all
  expanded steps.

Exceeding any bound fails closed with an error rather than truncating silently.

This helper does not parse raw Gherkin feature files, compare `DataTable` or
`DocString` arguments, normalize whitespace or semantics across steps, or
verify runtime behavior.
