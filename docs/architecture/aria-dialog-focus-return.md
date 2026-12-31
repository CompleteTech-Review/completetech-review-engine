# Static ARIA dialog focus return comparison

`compareAriaDialogFocusReturn` is a bounded internal helper in `@ctr/evidence`.
It compares explicit static focus restoration targets for retained dialog close
actions between two caller-normalized static snapshots (`before` and `after`).
It does not parse source files, execute a browser, inspect a live DOM, infer
actual runtime focus, or assign new WCAG mappings.

## Supported subset

- Nodes belong to an explicit `document` with an `id`, a `parentId` (`null` for
  a root), caller-supplied `visibility` (`'visible'`, `'hidden'`, or
  `'unknown'`), `focusability` (`'focusable'`, `'nonfocusable'`, or
  `'unknown'`), native control `disabled` state (`boolean` or `'unknown'`), and
  a repository-relative source `location`.
- Close actions are matched across `before` and `after` by the tuple
  `(document, dialogInstanceId, closeActionId)`. Close actions present in only
  one snapshot are counted in `skippedUnretained`.
- Repeated node IDs and dialog IDs across different `document` values are
  strictly isolated and never cross-resolve.
- For a retained close action whose `before` target was statically resolvable,
  unique, visible, focusable, not disabled, and outside the dialog's dismissed
  subtree, the `after` target is classified as:
  - **Regressed** (`regressions`, `status: 'regression'`): `missing_target`,
    `target_removed` (explicit `kind: 'none'`), `target_hidden`,
    `target_disabled`, `target_nonfocusable`, or `inside_dismissed_subtree`.
  - **Inconclusive** (`inconclusive`, `status: 'inconclusive'`):
    `dynamic_reference`, `duplicate_target` (multiple nodes with the same `id`
    in one document), `incomplete_visibility`, `incomplete_focusability`,
    `incomplete_disabled`, or `incomplete_ancestry` (missing/duplicate dialog
    node, missing/duplicate parent, or ancestry cycle).
  - **Valid** (counted in `retainedValidCount`): a unique, visible, focusable,
    non-disabled target outside the dismissed subtree, including a different
    valid alternative target or a control in a still-open parent dialog.
- When a target has both a definite regression defect and an incomplete fact, it
  is reported in `regressions`.
- Source locations, provenance, and rule mappings reuse `mapAriaRuleEvidence`.
  No new WCAG mappings are assigned: without a caller-supplied matching rule,
  diagnostics are marked `mapping: 'unmapped'` with empty `wcag`.
- Output arrays are sorted deterministically regardless of input ordering, and
  all results are capped at Tier 0 `static_tool` evidence.

## Bounds and validation

- Follows `aria-hidden-focus-coverage.ts`: maximum of 1,000 nodes
  (`ARIA_DIALOG_FOCUS_RETURN_MAX_NODES`), 200 documents
  (`ARIA_DIALOG_FOCUS_RETURN_MAX_SCOPES`), and 1,000 close actions
  (`ARIA_DIALOG_FOCUS_RETURN_MAX_CLOSE_ACTIONS`) per snapshot.
- Duplicate close action identities within a snapshot, control characters in
  labels, labels over 512 characters, sparse arrays, and invalid locations,
  mappings, or provenance throw `Error('invalid normalized input')`.
- Duplicate node IDs within the same document are preserved (not rejected) so
  they can be reported as `duplicate_target` in `inconclusive`.

## Unsupported cases and limits

- Actual browser focus restoration, focus traps, `autofocus`, event-handler
  timing, and screen-reader announcements are not evaluated.
- Dynamic references (refs, callbacks, variables, or runtime `activeElement`
  expressions) are not resolved and are separated into `inconclusive` as
  `dynamic_reference`.
- Shadow DOM focus delegation, portals, `inert` propagation, CSS visibility
  inheritance, and custom ARIA disabled semantics beyond the caller-supplied
  `visibility`, `focusability`, and `disabled` facts are not inferred.
- Unretained close actions (added or removed between snapshots) are not compared.
- The caller is responsible for authenticating execution provenance and binding
  both snapshots and rule mappings to the reviewed revisions.
- Package exports, live execution paths, and policy remain unchanged; this
  helper is internal to `@ctr/evidence`.
