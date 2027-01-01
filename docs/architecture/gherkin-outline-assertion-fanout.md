# SpecTrace Gherkin outline assertion fanout

`analyzeGherkinOutlineAssertionFanout` is an internal offline helper in
`@ctr/evidence` that measures whether distinct `Examples` rows exercising
different inputs lose their distinct rendered `Then` assertions after a
`Scenario Outline` edit while their expected values remain distinct.

## Input model

The caller supplies two revisions (`before` and `after`) of already parsed,
normalized outlines bound to repository snapshots:

- Explicit identities:
  - Feature: `featureId`, `featurePath`.
  - Scenario: `scenarioId`, `scenarioName`.
  - `Examples` block: `examplesId`, optional `name` and `line`.
  - Row: `rowId` (stable across reordering), optional `line`, and `cells`.
- Caller-aligned columns:
  - `inputColumns` and `expectationColumns` are non-empty, disjoint lists of
    column names. Both must match between a scenario's `before` and `after`
    revisions and must exist in every `Examples` block header for that outline.
- Normalized `Then` steps:
  - Each step has a unique `id`, optional `line`, and an ordered list of typed
    `segments`: `{ kind: 'literal', text }` or `{ kind: 'placeholder', column }`.
  - Placeholder substitution runs in a single pass with no re-scanning of
    substituted values, so angle brackets inside cell values stay literal.

Ambiguous or malformed inputs fail closed with an error:

- Duplicate `(featureId, scenarioId)` within a revision.
- Duplicate `examplesId` within an outline.
- Duplicate `rowId` across all `Examples` blocks of an outline.
- Duplicate step `id` within an outline.
- Duplicate column headers in an `Examples` block, overlapping
  `inputColumns`/`expectationColumns`, mismatched column sets between `before`
  and `after`, or missing classified columns.
- Ragged rows whose `cells.length` does not match `headers.length`.

## Grouping and fanout rules

- Only scenarios present in both `before` and `after` (matched by
  `(featureId, scenarioId)`) and rows present in both revisions (matched by
  `rowId`) are compared.
- If any `Then` step placeholder column is absent from a row's `Examples` block
  headers in either revision, that row is excluded from grouping and recorded in
  `unresolvedRows` with `reason: 'unresolved_placeholder'` and the sorted
  missing column names.
- Rendered assertion sequences are keyed as `JSON.stringify(renderedSteps)` so
  newlines or delimiters inside cell values cannot collide across step
  boundaries.
- Eligible rows are grouped in O(n) by their complete rendered `after` assertion
  sequence rather than compared pairwise.
- A group is reported only when all of the following hold:
  1. At least two matched rows share the exact same complete `after` rendered
     assertion sequence.
  2. At least two distinct input tuples exist among those rows in both `before`
     and `after` (duplicate inputs alone do not qualify).
  3. At least two distinct expected-value tuples exist among those rows in both
     `before` and `after`.
  4. At least two distinct complete rendered `before` assertion sequences existed
     among those rows (so the coincidence is new).

## Output and evidence limits

- Top-level output carries `version`, `evidenceLevel: 'model_inferred'`,
  `representsTestExecution: false`, `summary`, `groups`, and `unresolvedRows`.
- Each group preserves `featureId`, `featurePath`, `scenarioId`, `scenarioName`,
  counts (`beforeDistinctAssertionCount`, `distinctInputCount`,
  `distinctExpectedCount`, `affectedRowCount`), and per-row `before`/`after`
  `Examples` block identities and optional line numbers.
- Cell values, rendered assertion text, and literal step text are never emitted.
- Groups, rows within groups, and unresolved rows are sorted deterministically
  regardless of input order.
- Evidence is capped at `model_inferred` and makes no runtime or execution
  claims.

## Input and output bounds

Exceeding any bound fails closed with an error rather than truncating silently:

| Constant                   | Limit  | Scope                                                      |
| -------------------------- | ------ | ---------------------------------------------------------- |
| `MAX_OUTLINES`             | 1000   | Scenario Outlines per revision                             |
| `MAX_EXAMPLES_BLOCKS`      | 2000   | Total `Examples` blocks per revision                       |
| `MAX_COLUMNS`              | 128    | Columns per block header or classification list            |
| `MAX_ROWS`                 | 10000  | Total `Examples` rows per revision                         |
| `MAX_THEN_STEPS`           | 256    | Normalized `Then` steps per outline                        |
| `MAX_SEGMENTS_PER_STEP`    | 256    | Segments per normalized `Then` step                        |
| `MAX_TOTAL_RENDERED_STEPS` | 20000  | Total `(matched row × Then step)` renders across revisions |
| `MAX_SINGLE_STEP_CHARS`    | 8192   | UTF-16 length of one rendered `Then` step                  |
| `MAX_TOTAL_RENDERED_CHARS` | 250000 | Cumulative UTF-16 length of all rendered `Then` steps      |
| `MAX_OUTPUT_GROUPS`        | 5000   | Emitted fanout groups                                      |
| `MAX_OUTPUT_ROWS`          | 10000  | Combined emitted affected and unresolved rows              |
| `MAX_ID_CHARS`             | 256    | UTF-16 length of identity strings and column names         |
| `MAX_TEXT_CHARS`           | 4096   | UTF-16 length of literal segments and raw cell values      |

This helper does not parse raw Gherkin feature files, execute scenarios, or
infer intended outcomes beyond the caller-supplied column classifications and
normalized `Then` step bindings.
