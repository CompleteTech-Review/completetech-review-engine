# ARIA tree explicit level and parent fit

`evaluateAriaTreeLevelParentFit` compares caller-normalized `aria-level` values
against caller-supplied parent relationships across `before` and `after`
snapshots of complete tree widgets. It does not construct a DOM, discover
ownership from markup, or claim browser or assistive technology behavior.

## What is checked

Each observation provides a `treeId` scope, an `id`, a `parentId` (`null` for
explicit roots), an optional positive explicit `level`, `complete` and
`virtualized` flags, an optional `parentUncertain` flag, a rule identifier, and
a repository-relative source location.

- **Separate tree scopes**: `id` and `parentId` resolution is strictly scoped
  to a single `treeId`. Identical IDs in separate trees do not collide, and a
  `parentId` that exists only in another tree is treated as missing.
- **Retained treeitems**: for items present in both `before` and `after`, a new
  parent-child mismatch is reported in `mismatches` when both child and parent
  have known explicit levels in `after`, `child.level !== parent.level + 1`, and
  the item was previously assessed as valid. Each mismatch includes both
  `childLocation` and `parentLocation`.
- **Pre-existing mismatches**: items that were already mismatched in `before`
  and remain mismatched in `after` are counted in `unchangedMismatches` rather
  than reported as new.
- **Explicit root levels**: items with `parentId: null` and explicit `level` are
  checked separately in `rootFindings` (expected level `1`) and are not mixed
  into parent-child `mismatches`. Pre-existing non-1 roots are counted in
  `unchangedRootIssues`.

## Unsupported and unassessed cases

The following cases are kept unassessed in `unassessed` and do not produce
mismatch findings:

- `incomplete_tree`: any observation in the tree scope has `complete: false`.
- `duplicate_id`: more than one observation shares the same `id` within the same
  `treeId`.
- `ambiguous_parent`: a child references a `parentId` that is duplicated within
  its `treeId`.
- `virtualized`: the item or its resolved parent is marked `virtualized: true`.
- `uncertain_parent`: the item sets `parentUncertain: true`.
- `missing_parent`: the item's `parentId` does not exist in the same `treeId`.
- `cycle`: the item belongs to, or descends from, a cycle in `parentId` links.
- `implicit_level`: either the item or its parent omits an explicit `level`.
- `prior_unassessed`: the item is mismatched in `after`, but could not be
  assessed in `before`, so the check does not claim it stopped matching.

## Input limits, provenance, and evidence level

This module follows `aria-grid-index-order.ts`:

- Each snapshot (`before` and `after`) is bounded to 1,000 observations and
  rejects sparse arrays, invalid identifiers, non-positive or non-integer
  levels, and invalid repository-relative paths with
  `Error('invalid normalized input')`.
- Caller-supplied execution provenance (`status: 'executed'`) and rule mapping
  metadata are validated and applied through `mapAriaRuleEvidence`. Supplied
  rule identities without a mapping remain explicitly `unmapped` with empty
  `wcag` arrays.
- Output arrays are deterministically sorted and independent of input order.
- Evidence is capped at Tier 0 `static_tool`. The caller must authenticate
  execution and bind the normalized snapshots and rule mappings to the reviewed
  revisions.
