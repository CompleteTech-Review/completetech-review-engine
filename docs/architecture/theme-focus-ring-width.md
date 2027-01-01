# Theme focus ring width reductions

`compareThemeFocusRingWidths` is an internal `@ctr/evidence` helper that detects
design token edits reducing a component's explicit focus outline width from a
positive length to zero across two normalized theme inventories (`before` and
`after`).

Each inventory lists named themes with a unique name, file label, completeness
flag and unique token keys. Each token is either an alias pointing to another
exact key in the same theme, or a terminal width definition with optional
caller-normalized `value` (finite number) and `unit` (`'px'`, `'rem'` or `'em'`).
A token cannot combine `alias` with `value` or `unit`.

Each usage site supplies a `component`, `theme`, optional `afterTheme`, source
`file`, positive integer `line` and token `key`. When `afterTheme` is omitted,
both sides resolve within `usage.theme`. Alias traversal follows the same
same-theme bounded traversal conventions as `validateDesignTokenReferences` and
`compareDesignTokenUnits`. Identical coordinates are deduplicated, and output
arrays are sorted deterministically independent of input order.

## Reductions vs. unresolved cases

A `focus-ring-width-reduced-to-zero` diagnostic is emitted in `reductions` only
when:

- The resolved theme exists and is marked `complete: true` on both sides.
- Both alias chains terminate without cycles or missing references.
- Both terminal tokens have a finite non-negative `value` and a supported unit
  (`'px'`, `'rem'` or `'em'`, exact case-sensitive match).
- `before.value > 0` and `after.value === 0` (negative zero is normalized to `0`).

Each reduction retains the usage site (`component`, `theme`, `afterTheme`,
`file`, `line`, `key`) and both terminal definitions (`theme`, `themeFile`,
`terminalKey`, `value`, `unit`). A shared token used by multiple components
emits one reduction per distinct usage site.

Zero-to-zero unit changes (such as `0px` to `0rem`), positive-to-positive edits
and zero-to-positive restorations do not emit a reduction diagnostic.

Cycles, missing references, incomplete inventories, invalid widths and
unsupported units are kept separate in `unresolved` and are never treated as
zero:

- `unknown-theme`: theme is absent from the inventory.
- `incomplete-theme`: token resolved to a terminal definition in a theme marked
  `complete: false`.
- `missing-reference`: direct or aliased key is absent from a complete theme.
- `unknown-reference`: direct or aliased key is absent from an incomplete theme.
- `alias-cycle`: alias traversal repeated a key within the same theme.
- `missing-value`: terminal token has no `value`.
- `invalid-width`: terminal token has a negative numeric `value`.
- `missing-unit`: terminal token has no `unit`.
- `unsupported-unit`: terminal token uses a unit outside `'px'`, `'rem'` and
  `'em'`.

## Bounds

- At most 500 themes per side (`before` and `after`).
- At most 20,000 total tokens per side.
- At most 5,000 usage sites.
- At most 1,024 characters per label or unit string (non-empty after trim).
- At most 1,000,000 total label and unit characters across the input.
- At most 1,000,000 combined alias resolution steps across both sides.

Malformed, duplicate, ambiguous or oversized inputs throw without partial
results. Input objects are not mutated, extra properties are not copied into
output, and the helper performs no I/O.

## Evidence limits

Results report `static_tool` evidence about the configured outline width token
values only. This helper does not parse CSS, evaluate rendered pixels, check
alternative focus indicators (`box-shadow`, borders or background shifts), infer
that keyboard focus is invisible, or imply that any WCAG or browser test ran.
The helper stays internal and is not exported from the package entry point.
