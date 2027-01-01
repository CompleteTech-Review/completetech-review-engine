# ARIA menuitemradio group selection conflicts

`evaluateAriaMenuRadioGroupSelection` is an internal offline helper in
`@ctr/evidence` that compares caller-normalized `before` and `after` ARIA role
and ownership snapshots to detect menus or explicit radio groups that newly
contain multiple checked `menuitemradio` items.

## Input contract

- **`provenance`**: Separate `AriaExecutionProvenance` argument
  (`status: 'executed'`, `tool`, exact `toolVersion`) validated through
  `mapAriaRuleEvidence`. Execution provenance is never read from snapshot
  payloads.
- **`mappings`**: Versioned WCAG rule mapping passed to `mapAriaRuleEvidence`.
  Matched rules receive their configured `findingType` (`aria` or `semantics`)
  and WCAG criteria; unmatched rules remain explicitly `mapping: 'unmapped'`
  with an empty `wcag` list.
- **`input.rule`**: Optional rule identifier (defaults to
  `aria/menu-radio-group-selection-conflict`).
- **`input.before` and `input.after`**: Each snapshot supplies:
  - `nodes`: Caller-normalized role records (`id`, lowercase `role`, optional
    `ariaChecked` in `'true' | 'false' | 'mixed' | 'unknown'`, and a validated
    repository-relative `location`). Node IDs must be unique within a snapshot.
  - `ownership`: Caller-normalized ownership edges (`ownerId`, `ownedId`,
    optional `source` in `'dom' | 'aria-owns'`). Both endpoints must reference
    nodes present in the same snapshot.

## Resolution and comparison rules

1. **Menu and group boundaries**:
   - Each `menu` and `menubar` defines an independent menu container.
   - Direct `menuitemradio` items owned by a menu (including through transparent
     structural wrappers `none`, `presentation`, and `generic`) belong to the
     menu's implicit group (`groupId === menuId`, `groupKind: 'menu'`).
   - Each explicit `group` owned within a menu starts a separate radio selection
     boundary (`groupKind: 'group'`) under the same containing `menuId`,
     including nested explicit groups.
   - Nested `menu` or `menubar` nodes stop outer menu/group traversal and are
     resolved independently as their own containing menus.
2. **Item state and role filtering**:
   - Only `menuitemradio` nodes with `ariaChecked: 'true'` count toward a
     group's checked radio items.
   - Unchecked (`'false'`) and unknown (`'unknown'`, `'mixed'`, or omitted)
     states are excluded from the checked radio count; any unknown-state radio
     item marks overall `status: 'incomplete'` and is tallied in `summary`.
   - `menuitemcheckbox` nodes are excluded from radio counts regardless of their
     checked state and tallied in `summary`.
3. **Before/after diffing**:
   - Groups are paired by `(menuId, groupId)`.
   - A diagnostic is emitted only when a group contains two or more checked
     `menuitemradio` items in `after` and contained zero or one in `before`
     (including newly added groups and checked items moved between groups).
   - Pre-existing conflicts (`before` already had two or more checked radio
     items) are counted in `summary.preExistingConflicts` without emitting a
     new diagnostic.
   - Diagnostics carry deterministic sorted `checkedItemIds`, `checkedItems`,
     `beforeCheckedItemIds`, `groupId`, `groupKind`, `menuId`, `menuRole`, and
     `menuLocation`.
4. **Duplicate ownership and cycles**:
   - Repeated identical `(ownerId, ownedId)` edges are deduplicated so one radio
     item is never double-counted.
   - Iterative Tarjan SCC plus self-loop detection identifies ownership cycles;
     cyclic nodes are recorded in `anomalies` (`ownership_cycle`) and excluded
     from traversal so evaluation always terminates.
   - Nodes claimed by two or more distinct non-cycle owners are recorded in
     `anomalies` (`duplicate_ownership`) and excluded rather than guessing
     precedence across owners.
   - Explicit `group` nodes outside any `menu` or `menubar` that own
     `menuitemradio` items are recorded in `anomalies` (`unowned_menu_group`).
   - When a group's `menuId` or `groupId` was excluded in `before` due to a
     cycle or ambiguous ownership, new-conflict claims for that group are
     suppressed while retaining `status: 'incomplete'`.

## Bounds and limitations

- Snapshots are bounded to 1,000 nodes and 2,000 ownership records each.
  Identifiers are bounded to 128 characters, roles to 64 characters, and paths
  to 512 characters. Sparse arrays, dangling ownership references, duplicate
  node IDs, and malformed locations reject the entire call with
  `invalid normalized input` without echoing values.
- Evidence is capped at Tier 0 `static_tool` with `evidenceClaims` explicitly
  declaring `conformance: false`, `browserExecuted: false`, and
  `runtimeInteraction: false`.
- This module does not parse HTML/JSX, compute runtime DOM mutations, simulate
  keyboard or pointer menu interactions, run a browser or assistive technology,
  or claim WCAG conformance.
- Shared package exports, specialist manifests, and sandbox wiring remain
  unchanged; callers must authenticate execution provenance and snapshot binding
  and supply reviewed WCAG rule mappings.
