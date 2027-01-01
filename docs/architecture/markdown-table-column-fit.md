# Offline Markdown table column fit

`compareMarkdownTableColumnFit` reports a retained body row when its cell count
matched its header in `before` and differs from its header in `after`. It ignores
repairs and all baseline mismatches, even if the discrepancy grows or changes
direction. A newly added table or row has no prior fit to compare.

## Parser contract

Supply two snapshots of the documents under review. Each snapshot has a
`complete` flag and a `tables` array. Match tables by exact, case-sensitive
`documentPath` and stable `tableId`, then body rows by stable `rowId` within that
table. The caller must establish these identities across revisions. Reordering
tables or rows and moving lines within the document preserve the match.
The helper makes no guesses from positions, headings or cell contents.

Each table has one `header` and an array of body `rows`. Each has a one-based
source `line` and a nonempty `cells` array. A trusted parser supplies one string
per source cell **before** any renderer pads short rows or drops extra cells.
Keep empty cells as empty strings. Omit the alignment row and optional outer
pipes. For example, both of these rows have two cells when the parser treats
the escaped pipe and inline code as cell content.

```markdown
| a\|b | `x|y` |
a\|b | `x|y`
```

The helper counts array entries. It never splits strings or interprets Markdown.
Mark the entire snapshot incomplete if extraction, cell boundaries or identity
mapping are uncertain. Omit unusable records. If either snapshot is incomplete,
`unresolved` identifies the affected side (`before`, `after` or `both`) and
`findings` is empty, even when no tables were returned.

## Findings and limits

Each affected row carries its ID, both lines and widths, and the number of
`missing-cells` or `extra-cells` relative to the current header. The finding
includes the document, table ID and both header lines and widths. For example,
widening a two-cell header to three groups all retained two-cell rows in one
`changedWidth: 'header'` finding. Rows whose own widths changed get individual
findings with `row` or `both`, depending on whether the header also changed.
The comparison cannot identify which column was intended or whether a renderer
will display a problem. Results sort by serialized document and table identity,
then the header group first and individual rows by ID. Group members sort by ID.
Cell contents and source excerpts stay out of results.

Each snapshot allows up to 1,000 tables, 1,000 body rows and 1,000 cells total
including headers. Canonical repository-relative slash-separated paths are
limited to 512 characters, nonempty IDs to 256 and cell strings to 2,048.
ASCII controls and DEL are rejected. Lines must be positive safe integers,
unique within each document, with body lines after their header. Duplicate
identities within their scope, invalid records and exceeded limits raise
`invalid normalized input` even for incomplete snapshots.

Raw Markdown, multiline cells, spanning cells, HTML tables, delimiter syntax,
file renames and moves between tables are outside this comparison. The caller
must verify authorization, repository and revision provenance, parser behavior
and completeness. Like [reference retargets](markdown-reference-retarget.md),
this internal helper provides at most `static_tool` evidence. It reads no
checkout, runs no sandbox or CI tools and changes no manifest or UI.
