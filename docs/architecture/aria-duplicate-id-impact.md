# Static ARIA duplicate ID impact detection

`detectAriaDuplicateIdImpacts` is an internal, bounded offline helper in
`@ctr/evidence`. It compares two caller-supplied normalized document snapshots
(`base` and `head`) to identify previously unique `aria-labelledby` and
`aria-describedby` references made ambiguous by a newly duplicated ID in the
same document and tree scope.

## Reuse and input assumptions

The helper delegates document validation, bounds checking, document and
tree-scope isolation, ASCII-whitespace tokenization, and case-sensitive ID
resolution to `inspectAriaRelationshipTargets` from
`aria-relationship-targets.ts`. It does not parse source files, execute a
browser, infer attributes, or access a live page.

Callers must supply:

- Two revisions (`base` and `head`), each containing normalized `documents`
  that satisfy `inspectAriaRelationshipTargets` bounds and validation rules
  (at most 200 documents, 20,000 nodes, 20,000 relationship tokens, and
  1,000,000 aggregate characters per revision).
- An explicit, stable, unique `sourceId` (non-empty string up to 512
  characters with no ASCII control characters) on every node that carries
  `ariaLabelledby` or `ariaDescribedby`. Missing or duplicate `sourceId`
  values are rejected with `invalid normalized input`.
- Accurate `complete` and `dynamicContent` flags and repository-relative source
  locations bound to the reviewed revisions.

## Grouping and classification

Documents with `complete: false` or `dynamicContent: true` in either revision
are skipped and recorded in `skippedDocuments` with reason
`incomplete_inventory` or `dynamic_content`, setting `status` to
`'incomplete'`.

For documents that are complete and static in both revisions, referring nodes
are matched across revisions by `sourceId` regardless of line, column, or file
location changes. A reference is reported as impacted only when:

- the referring node stays in the same document and tree scope,
- the attribute and IDREF token resolved uniquely (`resolved`) in `base`, and
- the same attribute and IDREF token resolves as `duplicate` in `head`.

Repeated tokens on the same control and attribute are deduplicated. Unrelated
duplicate IDs, pre-existing duplicates, repaired ambiguity, deleted controls,
newly added controls, and identical IDs in separate documents or tree scopes
are not reported as impacted.

Impacted references are grouped deterministically by `(document, treeScope,
targetId)`. Each group records the sorted `baseTargetLocations` and conflicting
`headTargetLocations`, and each entry in `affectedControls` preserves
`sourceId`, `attribute`, `token`, `baseLocation`, and `headLocation`.

## Evidence limits

Results are capped at `evidenceLevel: 'static_tool'`. The helper reports only
structural ID-reference ambiguity introduced between the two snapshots. It does
not compute or infer rendered accessible names, assert a WCAG violation, or
establish browser accessibility conformance. The caller remains responsible for
snapshot authenticity, extraction provenance, completeness flags, and binding
results to the reviewed revisions.
