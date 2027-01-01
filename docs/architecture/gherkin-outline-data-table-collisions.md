# SpecTrace Gherkin outline data table collisions

`analyzeGherkinOutlineDataTableCollisions` is an internal offline helper in
`@ctr/evidence`. It detects usable rows in the same Scenario Outline and
requirement scope whose expanded step text and parsed step data tables are
identical even though their Examples input rows differ. This can reveal that a
table placeholder edit has made previously distinct example inputs equivalent.
It is a static comparison of one supplied snapshot; it does not compare Git
revisions or infer when an edit happened.

The helper reuses `analyzeGherkinExampleBindings` for example header and row
validation, placeholder binding, ragged-row filtering, and effective
requirement attribution. Extra fields on authorized targets are stripped by
that binding helper.

## Input contract

The caller supplies bounded parsed outline structures and authorized targets
bound to one repository snapshot:

- Outline identity, examples blocks, headers, and example rows follow the
  `gherkin-example-bindings` contract.
- Each step has `text`, `placeholders`, and explicit non-overlapping UTF-16
  `placeholderSpans` for placeholders in step text. `placeholders` declares
  names used by both step text and its table cells.
- `argumentKind: 'data_table'` requires `dataTable.rows`, each with an ordered
  `cells` array. A cell has literal `text` and optional `placeholders` and
  `placeholderSpans` using the same explicit span convention. Table cell
  placeholders bind to the enclosing Examples row headers. Literal text outside
  spans, including angle brackets, is kept literal.
- Steps with `argumentKind: 'doc_string'` or `'unknown'` make the whole outline
  ineligible and are listed under `skippedOutlines`. Text-only steps use
  `argumentKind: 'none'` and must not carry a data table.

The caller parses Gherkin, supplies line locations, normalizes requirement
references, authorizes the target inventory, and binds all inputs to the same
snapshot. This module does not read feature files or access GitHub.

## Comparison and output

Each usable row is expanded in one pass. Substituted cell text is not scanned
again. Expanded signatures encode step order, each table's row order, and each
row's cell order as nested arrays, so delimiters in cell contents cannot merge
or reorder boundaries. Rows are compared only inside the same `(path,
outlineLine, scenario)` and effective requirement scope.

A collision pair is emitted only when the two source Examples rows have
different ordered `(header, value)` input tuples and their expanded step text
and table cells match exactly. Results include authorized requirement
references, row coordinates, `model_inferred` evidence, and no cell values or
expanded text. A global `MAX_REPORTED_PAIRS` bound caps pair output; groups with
omitted pairs set `pairsTruncated: true`. Pair ordering is deterministic.

All output remains `model_inferred`. The comparison never claims a scenario ran,
passed, failed, or was verified.

## Limits

The reused binding analyzer enforces its collection limits. This helper also
limits placeholder spans and expanded cells to 10,000 each, total expansion
work to 10,000 values, cumulative expanded text to 250,000 UTF-16 code units,
and one expanded value to 8,192 code units. Invalid parsed structures fail
closed. Table values are compared exactly; whitespace, Gherkin semantics,
parser correctness, runtime behavior, and historical changes are not verified.
Doc strings and unknown step arguments are not compared.
