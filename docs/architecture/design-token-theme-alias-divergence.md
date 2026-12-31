# Offline design token theme alias divergence

`compareDesignTokenThemeAliasDivergence` is an internal `@ctr/evidence` helper.
It compares caller-normalized theme token inventories before and after a
revision and reports a token usage that previously resolved to the same semantic
terminal key across every required theme but now diverges across themes. It does
not compare literal colors, inspect values, or assume that all theme differences
are defects.

## Required input

- `before` and `after`: theme inventories following the same exact-key,
  same-theme alias convention as `validateDesignTokenReferences`, with a
  declaration `line` on each token.
- `requiredThemes`: explicit list of exact, case-sensitive theme names that must
  participate in equivalence checking.
- `sharedKeys`: explicit caller list of token keys required to share a terminal
  token across all required themes. Keys outside this list are ignored.
- `usages`: `{ file, line, key }` usage coordinates. Duplicate `(file, line)`
  coordinates for the same key are deduplicated.

## Behavior

For each key present in both `sharedKeys` and `usages`, the comparator resolves
alias chains independently in every required theme on both sides using bounded
traversal.

- If every required theme resolves on both sides, themes are partitioned into
  equivalence groups by terminal token key.
- Shared intermediate alias changes and different chain shapes that still reach
  the same terminal key produce no diagnostic.
- If a key already diverged across required themes before the revision
  (`beforeGroups.length !== 1`), no `theme-alias-divergence` diagnostic is
  emitted.
- If all required themes shared one terminal key before and split into multiple
  terminal keys after, the comparator emits `theme-alias-divergence` with
  `beforeTerminalKey`, `afterGroups`, `divergentThemes`, deduplicated `usages`,
  and per-theme `paths` carrying both declaration and terminal declaration
  locations.
- When one theme is isolated in a single-member group against a larger group,
  or when one theme moved away from `beforeTerminalKey` in a two-theme split,
  `divergentThemes` identifies that outlier theme.
- If any required theme is unknown, incomplete (`complete: false`), has a
  missing reference/override, or contains an alias cycle, the helper emits
  `unresolved-chain`, sets `conclusive: false`, and does not report that key as
  divergent.

Diagnostics and nested lists are sorted deterministically so input order does
not affect output.

## Input limits

- At most 500 themes and 20,000 tokens per revision.
- At most 500 required themes, 5,000 shared keys, and 5,000 usages.
- Labels and keys are non-empty strings up to 1,024 characters.
- At most 1,000,000 combined label characters.
- At most 1,000,000 combined resolution steps across both revisions.
- Duplicate themes, tokens, required themes, or shared keys and invalid line
  numbers are rejected.

## Static limitations

Inventories, `complete: true` flags, `requiredThemes`, `sharedKeys`, and usages
are caller-supplied static snapshots. This helper performs no parsing, I/O, tool
execution, shared export, or CI action. It cannot determine whether two distinct
semantic terminal keys resolve to the same rendered color, whether a theme
difference is intentional outside `sharedKeys`, or whether a review tool ran in
a trusted sandbox. Any `static_tool` evidence level ceiling requires a trusted
runtime to authenticate and bind complete inputs and execution.
