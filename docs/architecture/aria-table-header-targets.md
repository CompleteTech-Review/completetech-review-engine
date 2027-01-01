# Explicit table header target coverage

`evaluateAriaTableHeaderTargets` checks explicit, normalized `headers` token references in an inventory of documents, tables, and cells. A token resolves only when its ID is unique across that document and its target is a header cell in the source cell's table. Nested tables retain separate table identities. IDs in another document do not participate in resolution.

The result distinguishes missing IDs, targets that are ordinary data cells, header cells in another table, and duplicate IDs. A duplicated token in one `headers` value is evaluated once. Diagnostics include a source location and include target locations only when the inventory proves a unique target. Accessibility rule and WCAG metadata come from the caller's mapping and findings are capped at `static_tool`.

Every document declares `complete` or `partial` coverage. A missing ID in a complete document is reported as missing; in a partial document it becomes `incomplete-coverage` and the overall result is incomplete. Other proven reference problems can still be reported alongside incomplete coverage.

The inventory is caller-normalized and statically bounded. This check does not parse HTML, infer implicit header scope, establish table semantics, or model browser and assistive technology behavior. The caller must supply trustworthy locations, table membership, header/data classification, coverage, and rule mapping.
