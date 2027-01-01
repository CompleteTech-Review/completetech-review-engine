# Gherkin unused example columns

`detectGherkinUnusedExampleColumns` is an internal, offline helper in
`@ctr/evidence`. It compares caller-provided previous and head snapshots and
reports a column only when its normalized Scenario and Examples identities
match, the column was used previously, the header remains at head, and no
caller-identified head placeholder use refers to it.

## Supported input subset

Each block supplies normalized `scenarioIdentity` and `examplesIdentity`,
source coordinates, headers with 0-based column indices, and explicit uses.
Use locations are `outline_name`, `step`, `data_table`, and `doc_string`.
Placeholder names come only from each use's `placeholders` list. The helper
does not parse Gherkin and does not infer a placeholder from angle-bracket text,
including comment text. Callers must parse the feature and identify actual
placeholder references before calling it.

Previously used header names are collected across every previous use in the
same normalized block. Head uses are collected across every head use in that
block, so a use moved between supported locations continues to count. A removed
header is not reported. A header that was already unused in the previous
snapshot is not newly unused and is not reported. Different normalized scenario
identities remain distinct even when the visible scenario names match.

Every report includes the current block coordinates and header line and column
index for review. Results are sorted deterministically. Blocks, headers, uses,
and placeholder names are bounded to 10,000 entries per corresponding
collection; strings and source lines are validated. The helper does not change
shared exports, runtime wiring, or evidence ceilings.

## Limitations

The identities, parser output, and explicit placeholder-use lists are caller
responsibilities. Incorrect normalization or omitted uses can produce missed or
spurious reports. The helper does not parse comments, tables, doc strings, or
outline names itself, and reports only `model_inferred` evidence. It does not
claim that scenarios ran or failed.
