# SpecTrace Gherkin example bindings

`analyzeGherkinExampleBindings` is an internal offline helper in
`@ctr/evidence` that extends SpecTrace's scenario coverage analysis to
distinguish a `Scenario Outline` with usable instantiated examples from a
requirement tag pointing at an uninstantiable outline or `Examples` block.

## Supported input subset

The caller supplies bounded, already parsed outline structures bound to a single
repository snapshot:

- `outlines`: each entry contains `path`, `line`, `name`, outline-level
  `references`, parsed `steps` (`line`, `text`, caller-identified
  `placeholders`), and `examples` blocks (`line`, optional `name`, optional
  block-local `references`, `headers`, and data `rows` with `line` and `cells`).
- `authorizedTargets`: authenticated, authorized `{ kind, identifier, source? }`
  targets (`issue` or `project_requirement`). Extra fields on target objects
  (such as issue bodies) are stripped and never emitted.
- `inventoryComplete`: boolean distinguishing `unreferenced` / `missing`
  (complete inventory) from `unknown` (incomplete inventory).

The helper does not parse raw Gherkin feature files. Placeholder identification
comes strictly from `step.placeholders`, so literal angle brackets in
`step.text` (for example `<tag>` or `x < y`) that are not listed by the caller
are ignored and never treated as missing bindings.

## Validation and coverage rules

Each `Examples` block is validated independently while preserving valid sibling
blocks and valid sibling rows:

- `no_examples`: an outline has no `Examples` blocks; emits no usable rows and
  records a gap against the outline-level requirements (`examplesLine: null`).
- `empty_examples`: an `Examples` block has zero data rows; emits no usable
  rows and records a block-level gap against the outline and block
  requirements.
- `duplicate_column`: an `Examples` block repeats a column header name; blocks
  row instantiation for that block only and records all 0-based
  `columnIndices`.
- `missing_placeholder_binding`: a caller-identified placeholder used in one or
  more steps is absent from the block's `headers`; repeated placeholders are
  deduplicated with sorted `stepLines`, and row instantiation is blocked for that
  block only.
- `ragged_row`: a data row has a cell count different from `headers.length`;
  that row is excluded while valid sibling rows in the same block are
  preserved.

After usable rows are selected, `duplicateExamples` reports repeated inputs
within the same outline when their effective requirement references match.
The comparison uses each distinct placeholder declared by the parsed steps,
matched to its header by name, so header order and unused metadata columns do
not affect the result. It also compares rows across `Examples` blocks in that
outline. The first usable row is retained as `first`; each later match is
reported as `redundant` with its path and source lines. Outline identity and
the union of outline and block requirement references stay in the grouping,
so separate outlines and trace obligations remain separate. Cell values are
used only in an internal grouping key and never appear in results. Outlines
without placeholders do not produce duplicate reports because their rows do
not parameterize different step inputs. Repeated inputs are a maintenance
signal, but do not establish repeated or missing business coverage: this
helper does not decide which distinct business cases are required.

Diagnostics, usable rows, duplicate reports, gaps, and target coverage entries
are sorted deterministically regardless of input ordering. Every coverage
target reports one of:

- `referenced`: at least one usable instantiated example row resolved uniquely.
- `uninstantiable`: no usable rows resolved, and at least one gap links the
  requirement to an uninstantiable outline or block.
- `unreferenced`: no usable rows and no gaps, with `inventoryComplete: true`.
- `unknown`: no usable rows and no gaps, with `inventoryComplete: false`.
- `ambiguous`: multiple authorized targets share the same `{ kind, identifier }`.

All input collections (`outlines`, `steps`, `placeholders`, `examples`,
`headers`, `rows`, `cells`, raw references, expanded references, and
`authorizedTargets`) are bounded by `LIMIT = 10000`. The total placeholder
comparisons for usable rows are also capped by that limit; duplicate grouping
runs only over the selected usable rows.

## Evidence limits

All outputs remain capped at `model_inferred` trace coverage. Usable example
rows show only that the supplied synthetic structure has complete header/cell
bindings for a caller-tagged requirement; they never imply that any scenario
executed, passed, failed, or was verified in CI.

## Caller responsibilities

1. Parse raw Gherkin feature files and resolve line numbers for outlines, steps,
   `Examples` blocks, headers, and data rows (excluding comments).
2. Identify real placeholder names in `step.placeholders` and leave literal
   angle brackets out of `step.placeholders`.
3. Normalize requirement references, authenticate and authorize
   `authorizedTargets`, bind both inputs to one snapshot, and establish
   `inventoryComplete`.
