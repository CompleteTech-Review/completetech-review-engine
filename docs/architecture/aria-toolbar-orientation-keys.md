# Static ARIA toolbar orientation and key comparison

`compareAriaToolbarOrientationKeys` compares caller-normalized before and after
inventories. Toolbars are matched by stable document ID, tree-scope ID and local
toolbar ID. An omitted orientation has the ARIA horizontal default; the only
accepted explicit values are `horizontal` and `vertical`. Key bindings are
associated with an exact toolbar ID in the same tree scope, which keeps nested
composite toolbars' bindings separate.

The comparator reports a static discrepancy when a retained toolbar changes
effective orientation and its after-inventory still contains the complete arrow
pair for the former axis but lacks the complete pair for the new axis. A complete
pair for the new axis is sufficient even when the old pair remains, so support
for both axes is allowed. The comparator requires explicit normalized arrow-key
tokens and never parses JavaScript or infers runtime keyboard behavior. Empty
key inventories are ignored; incomplete or dynamic snapshots, duplicate local
toolbar IDs within a tree scope, and dynamic handlers yield `unknown`.

The caller supplies the versioned WCAG mapping. The helper copies its mapped
criteria into any finding and does not choose or validate the mapping's meaning.
Findings carry Tier 0 `static_tool` attribution and are static discrepancies
only. They do not establish actual keyboard behavior, WCAG conformance or the
correctness of extraction, completeness, locations or mapping.

Inputs are bounded to 200 documents per side, 20,000 total nodes, 20,000 key
tokens and 1,000,000 aggregate string characters. Document IDs, scope IDs,
toolbar IDs, keys, and criterion strings have individual length limits. Callers
remain responsible for authenticating snapshots and binding them to a reviewed
commit.
