# Static ARIA tabpanel target swap detection

`compareAriaTabPanelTargetSwaps` compares two caller-resolved ARIA tab
inventories (`before` and `after`) to detect when a retained tab switches its
`aria-controls` target to a different retained `tabpanel`, even when both
directions of the tab and panel relationships remain internally consistent.

It reuses `inspectAriaTabPanelPairing` to validate input bounds, document and
tree-scope isolation, single-token `aria-controls` resolution, and pairing
consistency. No browser, DOM execution, source parsing, or network access is
performed.

## Supported subset

- Matches tabs and panels strictly by stable `id` within the same
  `(document.id, treeScope)` pair. Reused IDs across separate documents or tree
  scopes are isolated.
- Requires both snapshots to be marked `complete: true` and
  `dynamicContent: false`, and requires unique IDs in scope.
- Requires both snapshots to report `status: 'consistent'` from
  `inspectAriaTabPanelPairing` and explicit reverse `aria-labelledby`
  back-references from the panel to its controlling tab.
- Emits a `tab_panel_target_swapped` review observation only when both the old
  and new target IDs remain uniquely present as `tabpanel` nodes in both
  inventories.
- Reports the current (`after`) tab source location alongside the previous
  source location and old/new panel IDs, sorted deterministically so DOM order
  changes do not create spurious findings.
- Applies the Tier 0 `static_tool` evidence ceiling and sets
  `wcagViolation: false` without attaching WCAG criterion IDs.

## Limitations

- Retargeting a tab to another panel is a review signal only. It does not by
  itself prove a WCAG violation, incorrect accessible naming, broken keyboard
  navigation, visibility issues, or runtime behavior.
- Replacement panels (where the old or new panel ID is not retained in both
  snapshots), unidirectional pairings without a panel-to-tab `aria-labelledby`
  back-reference, inconsistent pairings, ambiguous IDs, incomplete inventories,
  and dynamic content do not emit swap observations.
- Each inventory is subject to the bounds enforced by
  `inspectAriaTabPanelPairing` (200 documents, 20,000 nodes, 20,000 relationship
  tokens, and 1,000,000 aggregate string characters).
- The caller remains responsible for authenticating snapshots, resolving
  elements and locations, establishing completeness and dynamic-content flags,
  supplying the mapping version, and binding results to reviewed commits.
