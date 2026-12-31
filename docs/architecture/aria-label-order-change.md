# Static ARIA `aria-labelledby` order change detection

`detectAriaLabelOrderChanges` is an internal, bounded offline helper in
`@ctr/evidence`. It compares two caller-supplied normalized document snapshots
(`before` and `after`) to detect pure reorders of `aria-labelledby` IDREF token
sequences when the exact same uniquely resolved targets remain.

## Reuse and input assumptions

The helper delegates document validation, bounds checking, document and
tree-scope isolation, ASCII-whitespace tokenization, and case-sensitive ID
resolution to `inspectAriaRelationshipTargets` from
`aria-relationship-targets.ts`. It does not parse source files, execute a
browser, infer attributes, or access a live page.

Callers must supply:

- Two revisions (`before` and `after`), each containing normalized
  `documents` that satisfy `inspectAriaRelationshipTargets` bounds and
  validation rules (at most 200 documents, 20,000 nodes, 20,000 relationship
  tokens, and 1,000,000 aggregate characters per revision).
- An explicit, stable, unique `sourceId` (non-empty string up to 512
  characters with no ASCII control characters) on every node that carries
  `ariaLabelledby`. Duplicate `sourceId` values within a revision or missing
  `sourceId` values on `ariaLabelledby` hosts are rejected with
  `invalid normalized input`.
- Accurate `complete` and `dynamicContent` flags and repository-relative source
  locations bound to the reviewed revisions.

Only `aria-labelledby` tokens are compared; `aria-describedby` tokens are
ignored when aligning results from `inspectAriaRelationshipTargets`.

## Classification

Each `sourceId` present in only one revision is returned in `unpairedSources`.
Each `sourceId` present in both revisions is classified while preserving both
endpoints (`document`, `treeScope`, `location`, and original token sequence):

- **Indeterminate (`impact: 'none'`)** when:
  - the host changed document or tree scope (`scope_changed`),
  - either document inventory is incomplete (`incomplete_inventory`),
  - either document has dynamic content (`dynamic_content`),
  - any token resolves to multiple nodes in the same document and tree scope
    (`ambiguous_target`),
  - any token resolves as `unknown` (`unknown_target`), or
  - either token sequence repeats an IDREF token (`repeated_token`).
- **Missing target (`target_missing`, `impact: 'none'`)** when any token in
  either revision is missing from a complete, static inventory.
- **Target set changed (`target_set_changed`, `impact: 'none'`)** when all
  tokens resolve uniquely without repetition, but targets were added or
  removed (`addedTargets` and `removedTargets`).
- **Unchanged (`unchanged`, `impact: 'none'`)** when the exact same unique
  resolved token sequence remains, ignoring ASCII-whitespace-only edits and
  shifted line or column numbers.
- **Reordered (`reordered`, `impact: 'potential_naming_change'`)** when the
  exact same unique resolved targets remain in a different order.

## Evidence limits

Results are `static_tool` evidence at most. A `reordered` result reports only
a potential naming change from the static IDREF order. It does not calculate
browser accessible-name output, assert a WCAG violation, or establish
accessibility conformance. The caller remains responsible for snapshot
authenticity, extraction provenance, completeness flags, and binding results
to the reviewed revisions.
