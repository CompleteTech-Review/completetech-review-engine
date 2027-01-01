# SpecTrace Gherkin outline outcome collapse

`analyzeGherkinOutlineOutcomeCollapse` is an internal offline helper in
`@ctr/evidence` that detects when an authorized requirement's retained
`Scenario Outline` examples still exercise distinct inputs (`given` / `when`
expansions) across two revisions, but now expand to the same expected outcome
(`then` expansions, including inherited `and`, `but`, or `*` steps resolved as
`then`) after a `Then` placeholder is replaced by a constant.

It reuses:

- `analyzeGherkinExampleBindings` from `gherkin-example-bindings.ts` for usable
  row eligibility, ragged-row filtering, duplicate-column and missing-binding
  checks, and target authorization projection.
- `compareGherkinStepOutcomes` from `gherkin-step-outcomes.ts` for resolved
  step phase validation, parse/dialect/dynamic-expansion uncertainty, and
  cross-revision authorized target matching.

## Supported subset and input assumptions

The caller supplies bounded, already parsed outline snapshots bound to
`previous` and `head` revisions along with explicit stable correspondences:

- `outlineCorrespondences`, `blockCorrespondences`, and `rowCorrespondences`
  must be unique and explicit; rows are never paired implicitly by index, text,
  or line number.
- Each outline has a unique `id` and unique `(path, line)` per revision, unique
  `Examples` block `line` numbers per outline, and unique row `line` numbers per
  block.
- Each step carries `line`, `text`, `placeholders`, explicit non-overlapping
  UTF-16 `placeholderSpans` matching `<name>` tokens, source `keyword`,
  caller-resolved `resolvedKeyword`, and `argumentKind`
  (`'none' | 'data_table' | 'doc_string' | 'unknown'`).
- Only text-only steps (`argumentKind: 'none'`) in complete parses with known
  dialects, no `dynamicExpansion`, and resolved step keywords are expanded.
- Extra fields on `authorizedTargets` are stripped before emitting results.

## Comparison rules

- Non-outcome input expansion is the ordered list of expanded `given` and `when`
  steps for each retained row.
- Outcome expansion is the canonical sorted list of expanded `then` steps
  (including `and`, `but`, and `*` steps whose `resolvedKeyword` is `'then'`),
  so reordering assertions without losing distinction does not trigger a false
  collapse.
- A row whose non-outcome input expansion changed between `previous` and `head`
  emits `input_changed` and is excluded from collapse attribution.
- For each uniquely authorized requirement matched across both revisions, a head
  outcome bucket is reported as `outcome_collapse` only when it contains at
  least two retained corresponding rows with:
  - at least two distinct input expansions (even when `Given` and `When`
    expansions still differ), and
  - at least two distinct prior (`previous`) outcome expansions.
- Unchanged distinctions in a second assertion keep the rows' canonical outcome
  sets distinct and therefore do not trigger a collapse.
- Identical prior expectations are not reported as a collapse.

## Uncertainty diagnostics

All uncertainty is surfaced explicitly in `diagnostics` with sorted
deterministic ordering:

- `ambiguous_target`: a referenced requirement matched multiple authorized
  entries.
- `binding_blocked`: an outline, block, or row was blocked by
  `gherkin-example-bindings` (`no_examples`, `empty_examples`,
  `duplicate_column`, `missing_placeholder_binding`, or `ragged_row`).
- `incomplete_expansion`: an outline has `incomplete_parse`, `unknown_dialect`,
  `dynamic_expansion`, `unresolved_step_keyword`, `unsupported_step_argument`,
  `no_steps`, or `no_outcome_steps`.
- `incomplete_inventory`: `inventoryComplete` is `false` for an unknown
  reference.
- `incomplete_mapping`: an outline, block, or row lacks an explicit
  correspondence or a correspondence points to a missing entry.
- `input_changed`: a retained row's non-outcome (`given` / `when`) expansion
  changed between revisions.

## Output, privacy, and bounds

- Only trace locations (`outlineId`, `blockId`, `rowId`, paths, line numbers,
  optional `examplesName`), matched requirement identifiers, counts, and
  diagnostic codes are emitted.
- Expanded step text, raw cell values, header names, and extra fields on
  `authorizedTargets` are never returned.
- All outputs remain capped at `model_inferred` with
  `representsTestExecution: false` and never imply that any scenario ran,
  passed, failed, or was verified in CI.
- In addition to `LIMIT = 10000` collection bounds, expansion enforces
  `MAX_SPAN_COUNT = 10000`, `MAX_EXPANDED_STEPS = 10000`,
  `MAX_SINGLE_STEP_CHARS = 8192`, and `MAX_EXPANDED_CHARS = 250000`. Exceeding
  any bound throws instead of truncating silently.

## Out of scope

This helper does not parse raw Gherkin feature files, expand `DataTable` or
`DocString` arguments, infer row correspondences, perform semantic equivalence
matching on prose, or verify runtime behavior.
