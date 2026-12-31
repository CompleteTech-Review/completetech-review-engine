# SpecTrace Gherkin outline title bindings

`analyzeGherkinOutlineTitleBindings` is an internal offline helper in
`@ctr/evidence` that extends SpecTrace's Gherkin Scenario Outline example
binding check to placeholders appearing in the Scenario Outline title.

## Input model

The caller passes bounded, already parsed outlines extending
`GherkinExampleBindingOutline` with a separate `titlePlaceholders` array:

- `titlePlaceholders`: caller-identified placeholder names referenced in the
  outline title (`name`). Literal angle brackets in `name` (such as `<tag>` or
  `x < y`) that are not listed in `titlePlaceholders` are ignored.
- `steps`, `examples`, `references`, `authorizedTargets`, and
  `inventoryComplete`: identical to `analyzeGherkinExampleBindings`. Extra
  fields on `authorizedTargets` are stripped before emitting output; valid
  `source` attribution is preserved.

## Reuse and validation rules

The helper delegates row, header, duplicate-column, empty-block,
missing-block, and step-placeholder validation directly to
`analyzeGherkinExampleBindings`. It then compares each outline's
`titlePlaceholders` against each `Examples` block's `headers` using exact,
case-sensitive string matching:

- **Title-only missing binding**: otherwise usable rows from that block are
  moved out of `usableRows` into `titleBlockedRows`, retaining `path`,
  `outlineLine`, `examplesLine`, `rowLine`, `scenario`, optional
  `examplesName`, `missingTitlePlaceholders`, and
  `affectedAuthorizedReferences` (preserving `source`). A
  `missing_placeholder_binding` diagnostic is emitted with `titleLine` and
  `sources: ['title']`.
- **Repeated across title and steps**: when a missing placeholder appears in
  both `titlePlaceholders` and one or more steps, the diagnostic is merged into
  a single entry with `titleLine`, sorted `stepLines`, and
  `sources: ['title', 'step']`.
- **Sibling blocks and ragged rows**: each `Examples` block is evaluated
  independently so valid sibling blocks remain `referenced`. Ragged rows remain
  reported as `ragged_row` by the reused validator and are not included in
  `titleBlockedRows`.

Coverage and correlation are recomputed from the final `usableRows` so a
requirement backed only by title-blocked rows reports `uninstantiable` rather
than `referenced`. All collections and emitted authorized references are bounded
by `LIMIT = 10000`, and all output lists are sorted deterministically.

## Evidence limits

Substituted cell values (`row.cells`) are never read, echoed, or interpolated
into diagnostics or rows. All outputs remain capped at `model_inferred` and never
imply that any scenario executed, passed, failed, or was verified in CI.

## Caller responsibilities

1. Parse Scenario Outline titles, steps, and `Examples` blocks from raw Gherkin
   sources and resolve accurate line numbers.
2. Supply only real title placeholder names in `titlePlaceholders`, keeping
   literal angle brackets out of the token list.
3. Authenticate and authorize `authorizedTargets`, preserve their `source`
   attribution, bind inputs to a single snapshot, and set `inventoryComplete`.
