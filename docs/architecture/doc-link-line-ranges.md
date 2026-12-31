# Offline documentation source line ranges

`validateDocLinkLineRanges` checks caller-extracted links with explicit `#L12` or
`#L12-L20` fragments against a supplied file inventory. File kinds and exact line
counts belong to the caller and must describe the same revision as the links. A
count of zero is a known empty file; an omitted count is unavailable. If a target
is absent from an incomplete inventory the diagnostic says the inventory is
incomplete; if it is absent from a complete inventory the target is missing.

Relative paths resolve from the source file. Query strings before a fragment are
ignored. External URLs and fragments that are not line-shaped are ignored, so
ordinary Markdown heading anchors do not become line references. Malformed,
reversed, unsafe and out-of-range line coordinates produce ordered diagnostics
that retain the original source path and line. Repeated links stay repeated.

The helper does not read a checkout, fetch remote content, extract Markdown, infer
file kinds, count lines or establish revision identity. Its `static_tool` evidence
level describes this deterministic offline validation only. Callers must provide
complete extraction and inventory evidence and authenticate the revision.
