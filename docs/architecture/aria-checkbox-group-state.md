# ARIA checkbox group state

`mapAriaCheckboxGroupState` is an internal helper in `@ctr/evidence` that
statically compares a caller-identified aggregate checkbox against an explicit,
complete set of child checkboxes in the same document.

## Input assumptions

- `provenance` asserts an already-executed static tool (`status: 'executed'`,
  tool name and version). This helper does not run any tool or browser.
- `mappings` supplies the versioned WCAG rule mapping passed to
  `mapAriaRuleEvidence`. Unmapped rule identities remain explicitly `unmapped`
  with an empty WCAG list.
- `nodes` contains caller-normalized `role="checkbox"` entries scoped by
  `documentId`. Identical IDs in different documents remain isolated. Duplicate
  IDs inside one document are treated as ambiguous.
- `groups` supplies each parent checkbox reference with `parentId`,
  `ariaControlsIds`, `membershipComplete`, `aggregateRelationship`, rule
  identity and source location.
- `aggregateRelationship` must be `true` to confirm an aggregate relationship
  beyond a plain `aria-controls` reference. When `false`, the group is skipped
  as `not_aggregate`.
- `changedFiles` provides head-side changed line ranges indexed with the shared
  `changed-lines` helper.

## Evaluation rules

A mismatch diagnostic is emitted only when all of the following hold:

1. `aggregateRelationship` is `true` and `membershipComplete` is `true`.
2. `ariaControlsIds` is non-empty after deduplicating repeated ID tokens and
   does not reference `parentId` itself.
3. The parent and every child resolve to exactly one checkbox node in the same
   document.
4. The parent has a declared state in `true | false | mixed`, and every child
   has an unambiguous state in `true | false`.
5. The declared parent state differs from the expected state (`true` when all
   children are `true`, `false` when all are `false`, `mixed` otherwise).
6. The group location falls on a `changed_line`.

Empty or incomplete membership, missing or duplicate IDs, self-references, and
`unknown` or `mixed` child states are reported as `inconclusive` with no
diagnostic.

## Limits

- Inputs are bounded to 1,000 nodes, 1,000 groups, and 1,000 control IDs per
  group. Sparse arrays, non-checkbox roles, invalid states, and malformed paths
  or locations are rejected.
- Evidence is capped at Tier 0 `static_tool`. The helper does not parse markup,
  guess aggregate behavior from `aria-controls`, inspect a live DOM, execute
  keyboard interactions, or claim assistive technology testing or conformance.
- The caller must authenticate execution provenance, ensure snapshot binding,
  and supply authoritative rule-to-WCAG mappings.
