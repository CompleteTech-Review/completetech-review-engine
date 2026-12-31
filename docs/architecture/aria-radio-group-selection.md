# ARIA radio group selection

`evaluateAriaRadioGroupSelection` checks explicit mutually exclusive selection
in caller-normalized ARIA radiogroups. It is an internal, offline helper that
follows the input validation and Tier 0 `static_tool` evidence conventions of
`aria-role-state-contracts.ts`.

## Supported subset

- Accepts normalized `groups` (each with a repository-relative location,
  explicit `memberIds`, a `membershipComplete` flag and an optional
  `parentGroupId`) and normalized `controls` (each with a role, location,
  explicit `checked` state and caller-resolved `groupId` or `null`).
- For each complete, unambiguous group, reports `multiple_checked_radios` when
  more than one member with `role === 'radio'` has `checked === 'true'`.
- Includes the group location and all conflicting member locations.
- Keeps nested groups (via `parentGroupId`) and adjacent groups strictly
  separate. Parent chains are validated and cycles are rejected.
- Allows zero checked radios (no default choice is required) and one checked
  radio. Changing the selected member across snapshots reports no conflict.
- Ignores non-radio controls (such as `checkbox`) mixed inside a group.
- Treats duplicate membership within a group, cross-group duplicate membership,
  `control.groupId` mismatches, and radios assigned to a group but absent from
  `memberIds` as ambiguous, suppressing conflict claims for the affected groups.
- Treats `membershipComplete: false`, missing member references, and members
  with `groupId: null` as incomplete, suppressing conflict claims for the
  affected groups. Unowned or unknown-group radios increment
  `unresolvedControls`.
- Tracks `dynamic` radio checked states via `dynamicControls` and marks the
  overall result `incomplete` without guessing their runtime value.
- Bounds groups (1,000), controls (1,000), per-group member lists (1,000),
  total membership edges (10,000), and emitted diagnostics (1,000).
- Sorts `conflictingMembers` by `(path, line, column, id)` and `diagnostics` by
  `(path, line, column, groupId, code)` so reordered input yields identical
  output.

## Limitations

- Does not infer group ownership from DOM proximity or implicit semantics.
- Does not model native browser radio normalization, roving tabindex, keyboard
  behavior, or JavaScript state transitions.
- Does not parse source files, run linters or browsers, or supply WCAG
  mappings (`wcag` is always empty).
- Output is capped at Tier 0 `static_tool`. A `complete` result only reflects
  the supplied normalized snapshot and does not claim runtime conformance or CI
  execution.
- Remains internal to `@ctr/evidence` with no shared package export or runtime
  wiring.
