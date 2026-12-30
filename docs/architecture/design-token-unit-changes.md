# Offline design token unit changes

`compareDesignTokenUnits` is an internal `@ctr/evidence` helper that compares
caller-normalized terminal units of `dimension` design tokens referenced by
VisualGuard usages across two theme inventories or revisions (`before` and `after`).

Each revision provides theme inventories scoped by exact, case-sensitive theme name.
Each theme declares a unique name, file label, completeness flag and unique token keys.
A token is either a terminal definition with optional caller-normalized `type` and `unit`
fields, or an alias pointing to another exact key in the same theme. Alias chains follow
the same same-theme reference semantics as `validateDesignTokenReferences` and
`compareDesignTokenTypes`; intermediate alias `type` and `unit` fields are ignored in
favor of the resolved terminal token.

Each usage supplies a `theme`, optional `afterTheme`, changed file, positive integer
line and token key. When `afterTheme` is omitted, both `before` and `after` resolve
within `usage.theme`; when `afterTheme` is provided, `before` resolves within
`usage.theme` and `after` resolves within `usage.afterTheme`. Identical coordinates are
deduplicated. Output diagnostics in both `changes` and `unresolved` are sorted
deterministically by coordinate independent of input order.

## Proven differences vs. unresolved cases

A `dimension-unit-changed` diagnostic is added to `changes` only when:

- The usage's theme exists and is marked `complete: true` in both `before` and `after`.
- The token resolves without missing references or alias cycles in both revisions.
- Both resolved terminal tokens declare `type: 'dimension'`.
- Both resolved terminal tokens declare a non-empty `unit`.
- `before.unit !== after.unit` (exact, case-sensitive comparison).

Each entry in `changes` retains the usage location (`theme`, `file`, `line`, `key`) and
both resolved source definitions (`theme`, `themeFile`, `terminalKey`, `type`, `unit`).

Unproven cases are kept separate in `unresolved` with a `side` (`'before'` or `'after'`)
and one of these codes:

- `unknown-theme`: theme is absent from the inventory.
- `incomplete-theme`: token resolved to a terminal definition in a theme marked `complete: false`.
- `missing-reference`: direct or aliased key is absent from a complete theme.
- `unknown-reference`: direct or aliased key is absent from an incomplete theme.
- `alias-cycle`: alias traversal repeated a key within the same theme.
- `missing-type`: terminal token has no declared `type`.
- `non-dimension-type`: terminal token has a declared `type` other than `'dimension'`.
- `missing-unit`: terminal `dimension` token has no declared `unit`.

Stable units do not produce a diagnostic, even when a caller-side numeric value changed.
No pixel equivalence, unit conversion, CSS parsing, rendering or screenshot regression
is computed or claimed. Token values are never accepted in the contract, copied or
returned, and input objects are never mutated.

## Input limits

- At most 500 themes per side (`before` and `after`).
- At most 20,000 total tokens per side.
- At most 5,000 usages.
- At most 1,024 characters per label, type or unit string (must be non-empty after trim).
- At most 1,000,000 total label, type and unit characters across the input.
- At most 1,000,000 combined alias resolution steps across both sides.

Malformed, duplicate or oversized inputs throw without producing partial results. The
helper performs no I/O.

## Evidence ceiling

This helper returns raw diagnostics, not VisualGuard findings or provenance, and does
not assign an evidence level. Package exports, sandbox execution and publication remain
unchanged. The existing VisualGuard model finding contract remains capped at
`model_inferred`. A trusted runtime must authenticate and bind the inputs, verify
inventory completeness, execute the pinned helper offline or in a sandbox, and correlate
results before mapping independent evidence to at most `static_tool`.
