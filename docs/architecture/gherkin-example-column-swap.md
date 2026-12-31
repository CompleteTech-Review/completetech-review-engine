# SpecTrace Gherkin example column swap detection

`analyzeGherkinExampleColumnSwaps` is an internal offline helper in
`@ctr/evidence` that builds on `analyzeGherkinExampleBindings` to identify
changes between two caller-parsed `Scenario Outline` revisions where two
referenced placeholder columns consistently exchange their values while every
row keeps a valid width and every placeholder header remains present.

## Supported input subset

The caller supplies:

- `before` and `after`: arrays of caller-parsed `GherkinExampleBindingOutline`
  objects for the two revisions.
- `authorizedTargets` and `inventoryComplete`: passed directly to
  `analyzeGherkinExampleBindings`. Extra fields on target objects (such as
  issue bodies) are stripped and never emitted. Unauthorized targets are never
  reported. Ambiguous targets sharing `{ kind, identifier }` across multiple
  sources are omitted from `affectedRequirements`.
- `outlineCorrespondences`, `blockCorrespondences`, and `rowCorrespondences`:
  explicit stable mappings across revisions. Duplicate correspondence IDs or
  duplicate source/target locations are rejected.

The helper does not parse raw Gherkin feature files and does not execute any
scenario.

## Comparison rules

Each matched `Examples` block is evaluated independently after running
`analyzeGherkinExampleBindings` on both revisions:

- `binding_blocked`: emitted when either revision has `empty_examples`,
  `duplicate_column`, or `missing_placeholder_binding` on the matched block, or
  when a mapped row is `ragged_row`. Blocked blocks are not promoted to swap
  findings.
- `incomplete_mapping`: emitted when a correspondence references a missing
  outline, block, or row, or when an outline, block, or row lacks an explicit
  correspondence. Blocks with incomplete row mappings are not promoted to
  confirmed swaps.
- **Harmless header reordering**: cell values are resolved by header name rather
  than column position. Reordering headers together with their cells yields
  identical per-header values and produces no diagnostic.
- **Reordered rows and additional columns**: rows are matched strictly through
  `rowCorrespondences`, so reordering rows does not mask a swap. Additional
  unreferenced columns (or placeholders present in only one revision) are
  ignored when comparing pairs of shared referenced placeholders.
- `column_swap`: emitted for a pair `[a, b]` of shared referenced placeholders
  when every comparable row in the block satisfies `after[a] === before[b]` and
  `after[b] === before[a]`, and at least one row has `before[a] !== before[b]`.
- `ambiguous_column_swap`: emitted when every comparable row has repeated equal
  values (`before[a] === before[b] === after[a] === after[b]`) and the relative
  order of headers `a` and `b` changed between revisions, because the data
  cannot disambiguate whether values were exchanged.

Diagnostics expose only locations, placeholder names, counts, and uniquely
authorized requirement identities. Cell contents are never included in
diagnostics, messages, or summaries.

## Bounds and determinism

All input collections are bounded by `LIMIT = 10000`, and total pairwise column
comparisons across rows are bounded by `MAX_PAIR_COMPARISONS = 50000`. Exceeding
these bounds throws `Invalid gherkin example column swap input`. Diagnostics,
`affectedRequirements`, placeholder pairs, and row locations are sorted
deterministically regardless of input order.

## Changed example versus failed test

A `column_swap` diagnostic means only that two columns in a supplied
`Scenario Outline` example table exchanged their values between two revisions.
It is **not** a failed test result. All outputs remain capped at
`model_inferred` and never imply that any scenario was executed, passed,
failed, or verified in CI. Determining whether a changed example causes a test
failure requires running the test suite in CI.
