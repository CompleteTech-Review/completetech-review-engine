# Static ARIA tab and tabpanel pairing

`inspectAriaTabPanelPairing` checks caller-normalized document snapshots. It uses
explicit resolved roles, IDs, tree-scope identities, `aria-controls` and
`aria-labelledby` values, plus the document completeness and dynamic-content
flags. It does not parse source or infer roles and relationships.

For a tab with exactly one `aria-controls` token, the target must resolve once
in the same document and tree scope to an explicit `tabpanel`. When that panel
has an explicit `aria-labelledby` list, the check reports a consistency signal
if the list names another explicit tab and omits the controlling tab. Additional
non-tab label tokens are allowed. Missing relationship attributes do not
produce findings, and ambiguous references, incomplete inventories or dynamic
content yield unknown results. This is not a check for standalone missing
targets.

The WCAG references and their version come only from the caller supplied
mapping; the helper does not assign or verify criteria. Findings carry Tier 0
`static_tool` attribution. The signal compares two explicit associations and
can expose a likely swapped or stale panel label, but it does not establish
accessible names, correct keyboard behavior, visibility, browser behavior or
WCAG conformance. Keyboard behavior and visibility testing are outside this
check.

Input is bounded to 200 documents, 20,000 nodes, 20,000 relationship tokens
and 1,000,000 aggregate string characters, including mapping and document IDs. Each WCAG criterion is limited to 128 characters. The caller remains responsible for
authenticating the snapshot, extraction, locations, completeness claims,
mapping and binding to a reviewed commit.
