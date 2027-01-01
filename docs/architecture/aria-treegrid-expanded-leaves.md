# ARIA treegrid expanded leaves

`evaluateAriaTreegridExpandedLeaves` is an internal helper in `@ctr/evidence`
that compares normalized static treegrid snapshots across `base` and `head`
revisions to detect:

- newly declared `aria-expanded="true"` or `"false"` on a confirmed leaf row,
  and
- rows retaining `aria-expanded="true"` or `"false"` after losing their last
  child when the caller also confirms there are no deferred children.

## Input model and identity

- `provenance` asserts an already-executed static tool (`status: 'executed'`,
  tool name and exact version). The helper executes no tool, browser, or DOM
  query.
- `mappings` supplies the versioned WCAG rule mapping passed to
  `mapAriaRuleEvidence`. Unmapped rule identities remain explicitly `unmapped`
  with an empty WCAG list.
- Each snapshot declares `treegrids` (`treegridId`, `parentTreegridId`,
  `virtualized`, `inventoryComplete`) and `rows` (`treegridId`, `rowId`,
  `parentRowId`, optional `label`, `ariaExpanded`, `descendantsKnown`,
  `hasDeferredChildren`, `rule`, `location`).
- Identity across revisions is `(treegridId, rowId)`. Display labels are never
  used for matching, so siblings with identical labels remain isolated. Moving
  a row between parents preserves its identity while recalculating child counts
  for both parents. Nested treegrids have distinct `treegridId` values so rows
  and child counts cannot leak between outer and inner treegrids.
- `changedFiles` provides head-side changed line ranges indexed with the shared
  `changed-lines` helper.

## Evaluation rules

A violation diagnostic is emitted only when:

1. The row's head treegrid is complete (`inventoryComplete: true`) and not
   virtualized (`virtualized: false`).
2. The row has unambiguous `treegridId`, `rowId`, parent link (no missing
   parent or cycle), and child inventory.
3. The row confirms `descendantsKnown: true`, `hasDeferredChildren: false`,
   zero direct children in `head`, and `ariaExpanded` of `'true'` or `'false'`.
4. Either the row is new in `head`, previously had `ariaExpanded: 'absent'`, or
   previously had at least one direct child in a complete, non-virtualized
   `base` inventory.
5. The row's head location falls on a `changed_line` (otherwise it is counted
   as `unchanged`).

Removing `aria-expanded`, keeping a legitimate collapsed parent with children
or `hasDeferredChildren: true`, and pre-existing leaf violations are reported as
`ok`. Virtualized, incomplete, ambiguous, cycle-affected, missing-owner,
missing-parent, unknown-descendant, unknown-deferred-children, and unknown-base
rows are reported as `inconclusive` with no diagnostic.

## Limits and rollback

- Inputs are bounded to 1,000 treegrids and 1,000 rows per snapshot, 128
  characters per identifier, 256 per optional label, and 512 per path. Sparse
  arrays, unknown `treegridId` references, nested treegrid cycles, and invalid
  locations or mappings throw `Error('invalid normalized input')` without
  echoing caller values.
- Evidence is capped at Tier 0 `static_tool`. This helper does not inspect a
  live DOM, run tools, verify keyboard navigation, focus management, or screen
  reader behavior, or claim runtime interaction results or WCAG conformance.
- No public package exports, tool registrations, manifests, UI, or CI workflows
  are changed. Rollback consists of removing
  `packages/evidence/src/aria-treegrid-expanded-leaves.ts`, its test file, this
  note, and its changeset.
