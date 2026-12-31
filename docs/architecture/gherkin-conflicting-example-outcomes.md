# SpecTrace Gherkin conflicting example outcomes

`analyzeGherkinConflictingExampleOutcomes` is an internal offline helper in
`@ctr/evidence` that detects contradictory expectations among usable rows in a
single Gherkin `Scenario Outline`. It reuses `analyzeGherkinExampleBindings`
for row eligibility and authorized target resolution.

## Input contract

The caller supplies:

- `outlines`: bounded, already parsed `Scenario Outline` structures (same
  shape as `analyzeGherkinExampleBindings`) with explicit column
  classifications:
  - `inputColumns`: non-empty, duplicate-free array of input column names.
  - `expectedColumns`: non-empty, duplicate-free array of expected-output
    column names, strictly disjoint from `inputColumns`.
- `authorizedTargets`: authenticated, authorized `{ kind, identifier, source? }`
  targets (`issue` or `project_requirement`). Extra fields are stripped by
  `analyzeGherkinExampleBindings`.
- `inventoryComplete`: boolean distinguishing complete inventories from
  incomplete ones (`unknown` coverage).

Raw Gherkin parsing and scenario execution stay outside this helper.

## Grouping and conflict detection

1. `analyzeGherkinExampleBindings` filters out uninstantiable blocks and
   malformed rows (`no_examples`, `empty_examples`, `duplicate_column`,
   `missing_placeholder_binding`, `ragged_row`). Malformed sibling rows and
   blocks do not affect valid sibling blocks.
2. Each outline's usable `Examples` blocks must satisfy:
   - Every caller-classified input and expected column is present in the block
     headers (`missing_classified_column` otherwise).
   - All usable `Examples` blocks in the same outline share the same header set
     (`unstable_headers` otherwise). Column **reordering** is supported because
     tuples are projected by column name in canonical sorted order.
3. Usable rows in supported blocks are grouped by exact `(outline,
uniquely resolved requirement, input tuple)`. Tuples are encoded with
   `JSON.stringify` over cell arrays so delimiter-containing cell values (such
   as `|` or `\0`) cannot collide.
4. A conflict is surfaced whenever a group contains two or more distinct
   expected-output tuples. Duplicate equivalent rows (matching both input and
   expected tuples) do not create a conflict, and when a conflict exists,
   agreeing rows are grouped together inside the same variant.

Rows are never compared across different outlines, different requirements, or
ambiguous targets.

## Privacy and evidence limits

- Cell text is never emitted in conflicts, variants, diagnostics, or error
  messages. Outputs retain only file paths, outline/block/row line numbers,
  scenario and block names, column names, requirement identifiers, and counts.
- All results carry `evidenceLevel: 'model_inferred'` and never imply that any
  scenario executed, passed, failed, or was verified in CI.
- Coverage remains `unknown` for incomplete inventories and for requirements
  whose only usable rows fall in unsupported blocks (`missing_classified_column`
  or `unstable_headers`).
- Input collections, column classifications, and expanded group/variant counts
  are bounded by `LIMIT = 10000`.
