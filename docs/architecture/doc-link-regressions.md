# Offline documentation link regressions

`compareInternalDocLinkRegressions` compares two caller-supplied revisions using
`validateInternalDocLinks`. For each revision it passes the complete file
inventory and extracted link list to the validator separately. It maps every
returned `linkIndex` to the caller's stable `occurrenceId` before comparing the
diagnostics. Occurrence IDs must be unique within each revision. Input order can
change between revisions; matching never depends on array position.

The report contains diagnostics from the head revision only. Each diagnostic
includes the head source path and line, so moving a link updates its reported
location without changing its identity. A matching head diagnostic is
`pre-existing` when the same occurrence had the same diagnostic in the base;
otherwise it is `new`. Missing files and missing anchors are compared as
separate codes. A restored file or anchor has no head diagnostic and is omitted.
If the head reports `unknown-anchors`, or reports `missing-anchor` while the
base reports `unknown-anchors`, the head finding is `inconclusive`, since the
available anchor data cannot establish whether it was introduced by the
revision. A new occurrence with a confirmed head failure is `new`.

The result retains `static_tool` as its evidence level. The helper does not
extract Markdown links, fetch destinations, infer renderer slugs, read a
checkout, authenticate revisions, or establish that the supplied inventories
are complete. Callers must supply both complete file inventories, all extracted
links, and stable IDs for link occurrences. The output contains no destination
text. Invalid normalized input and duplicate occurrence IDs fail with the same
generic error.
