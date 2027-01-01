# Static ARIA `aria-describedby` order drift detection

`detectAriaDescriptionOrderDrift` is an internal, bounded offline helper in
`@ctr/evidence`. It compares two caller-supplied normalized document snapshots
(`before` and `after`) to detect pure reorders of distinct caller-resolved
`aria-describedby` text fragments when target membership stays the same.

## Reuse and input assumptions

The helper delegates document validation, bounds checking, document and
tree-scope isolation, ASCII-whitespace tokenization, and case-sensitive ID
resolution to `inspectAriaRelationshipTargets` from
`aria-relationship-targets.ts`. It follows the conventions of
`aria-label-order-change.ts` and does not parse source files, execute a
browser or assistive technology, infer attributes, or access a live page.

Callers must supply:

- Two revisions (`before` and `after`), each containing normalized
  `documents` that satisfy `inspectAriaRelationshipTargets` bounds and
  validation rules (at most 200 documents, 20,000 nodes, 20,000 relationship
  tokens, and 1,000,000 aggregate characters per revision, including
  `sourceId` and `descriptionText`).
- An explicit, stable, unique `sourceId` (non-empty string up to 512
  characters with no ASCII control characters) on every node that carries
  `ariaDescribedby`.
- Caller-resolved `descriptionText` on target nodes referenced by
  `aria-describedby` (up to 100,000 characters per target, no non-whitespace
  ASCII control characters).
- Accurate `complete` and `dynamicContent` flags and repository-relative source
  locations bound to the reviewed revisions.

Only `aria-describedby` tokens are compared; `aria-labelledby` tokens are
ignored when aligning results from `inspectAriaRelationshipTargets`.

## Classification and privacy

Each `sourceId` present in only one revision is returned in `unpairedSources`.
Each `sourceId` present in both revisions is classified while preserving both
endpoints (`document`, `treeScope`, `location`, and original token sequence):

- **Indeterminate (`impact: 'none'`)** when:
  - the host changed document or tree scope (`scope_changed`),
  - either document inventory is incomplete (`incomplete_inventory`),
  - either document has dynamic content (`dynamic_content`),
  - any token resolves to multiple nodes in the same document and tree scope
    (`ambiguous_target`),
  - any token resolves as `unknown` (`unknown_target`),
  - either token sequence repeats an IDREF token (`repeated_token`),
  - any resolved target is missing caller-supplied `descriptionText`
    (`missing_description_text`), or
  - the normalized multiset of description fragments changed between revisions
    (`description_text_changed`).
- **Missing target (`target_missing`, `impact: 'none'`)** when any token in
  either revision is missing from a complete, static inventory.
- **Target set changed (`target_set_changed`, `impact: 'none'`)** when all
  tokens resolve uniquely without repetition, but target IDs were added or
  removed (`addedTargets` and `removedTargets`).
- **Unchanged (`unchanged`, `impact: 'none'`)** when the normalized ID order
  is unchanged or when the normalized description text sequence is unchanged
  (including identical text under different IDs and ASCII-whitespace-only edits
  to ID lists or text).
- **Reordered (`reordered`, `impact: 'potential_description_change'`)** when
  the exact same unique resolved targets remain and their distinct normalized
  description fragments appear in a different order.

User-facing `descriptionText` is normalized only in memory for comparison and
is never copied into diagnostics or error messages.

## Evidence limits

Results are `static_tool` evidence at most (Tier 0). A `reordered` result
reports only a potential description change from static IDREF order and
caller-supplied text. It does not prove assistive technology execution,
calculate rendered accessible-description output, assert a WCAG conformance
failure, or establish accessibility conformance. The caller remains responsible
for snapshot authenticity, text extraction provenance, completeness flags, and
binding results to the reviewed revisions.
