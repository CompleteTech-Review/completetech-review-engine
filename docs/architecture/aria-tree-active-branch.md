# Static ARIA tree active branch

`inspectAriaTreeActiveBranch` compares caller-normalized treeitem ownership and expanded state for one matched tree in two static snapshots. The caller supplies the active treeitem identity in each snapshot, resolved parent IDs, completeness flags, and source locations. The helper follows the active treeitem's ownership path and reports when the active item itself or its nearest owning ancestor is explicitly collapsed in the after snapshot. It reports reparenting into a collapsed branch and does not treat a collapsed sibling as an ancestor.

The active treeitem must be present in both complete snapshots and keep the same identity. Incomplete ownership, missing nodes, cycles, or unresolved expanded state yield an unknown result. A changed active identity also yields unknown because this check does not infer the relationship between a moved active selection and the prior selection. The caller supplies the WCAG mapping; the helper validates its shape but does not verify its authority.

Results are Tier 0 `static_tool` evidence. The helper does not inspect a live DOM, execute a checker, assert runtime focus behavior, or establish WCAG conformance. Caller-resolved ownership, state, snapshot matching, source locations, and mappings remain evidence limits. Input is bounded to 20,000 total treeitems and 1,000,000 aggregate string characters.
