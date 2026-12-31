# Static ARIA hidden focus coverage

`evaluateAriaHiddenFocusCoverage` is a bounded internal helper in
`@ctr/evidence`. It evaluates caller-normalized, scoped node graphs to detect
explicitly focusable descendants under an ancestor with `aria-hidden="true"`.
It does not parse source files, execute a browser, inspect a live DOM, or run a
screen reader.

## Supported subset

- Nodes belong to an explicit `treeScope` with a scope-unique `id`, a
  `parentId` (`null` for a root), an `ariaHidden` state (`'true'`, `'false'`,
  `'unset'`, or `'dynamic'`), a caller-established sequential `focusability`
  state (`'focusable'`, `'nonfocusable'`, or `'uncertain'`), and a
  repository-relative source `location`.
- Separate `treeScope` values are strictly isolated: a `parentId` only resolves
  within the same `treeScope`.
- Ancestor traversal follows `parentId` links from a focusable node to the
  root. Every ancestor with `ariaHidden === 'true'` is recorded in
  `hidingAncestorIds` from nearest to outermost, with `hidingAncestorId` set to
  the nearest hiding ancestor.
- An inner `aria-hidden="false"` does not override or clear an outer
  `aria-hidden="true"` ancestor.
- Nodes with `focusability === 'nonfocusable'` (for example, disabled controls
  normalized by the caller) are skipped and counted in `skippedNonfocusable`.
- Uncertain focusability, dynamic ancestry, missing parents, and cycles are
  reported as `status: 'inconclusive'` with a specific `reason`
  (`'uncertain_focusability'`, `'dynamic_ancestry'`, `'missing_parent'`, or
  `'cycle'`).
- Source locations and rule mapping reuse `mapAriaRuleEvidence`. A violation is
  marked `mapping: 'mapped'` with `findingType` and `wcag` criteria only when
  the caller supplies a matching trusted rule for the provenance tool and
  version; otherwise it is `mapping: 'unmapped'` with empty `wcag`.
- Output diagnostics are sorted deterministically regardless of input node
  ordering, and all results are capped at Tier 0 `static_tool` evidence.

## Bounds and validation

- Maximum of 1,000 nodes (`ARIA_HIDDEN_FOCUS_MAX_NODES`) and 200 tree scopes
  (`ARIA_HIDDEN_FOCUS_MAX_SCOPES`) per invocation.
- Duplicate `id` values within the same `treeScope`, control characters in
  labels, labels over 512 characters, sparse arrays, and invalid locations or
  provenance throw `Error('invalid normalized input')`.
- Rule mapping and provenance validation follow the bounds in
  `aria-rule-evidence.ts`.

## Limits

- This check operates solely on caller-normalized static snapshots and does not
  verify browser rendering, computed styles, tab-order mechanics, shadow DOM
  focus delegation, or screen-reader behavior.
- The caller is responsible for establishing sequential focusability (including
  disabled states), authenticating execution provenance, and binding the input
  snapshot and rule mappings to the reviewed commit.
- Package exports, live execution paths, and policy remain unchanged; this
  helper is internal to `@ctr/evidence`.
