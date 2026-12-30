# Offline token theme type parity

`validateTokenThemeTypeParity` is an internal `@ctr/evidence` helper that checks
whether the same referenced design token resolves to compatible caller-declared
terminal types across supported themes at one revision, compared against a
caller-declared `referenceTheme`.

Whereas `compareDesignTokenTypes` compares declared terminal types across two
revisions (`before` and `after`), this helper compares themes within a single
revision.

## Supported input subset

Inputs follow the `validateDesignTokenReferences` conventions:

- `referenceTheme`: exact, case-sensitive name of the reference theme to compare
  against.
- `themes`: array of themes scoped by unique, exact, case-sensitive `name`. Each
  theme declares a `file` label, a `complete` boolean flag, and unique `tokens`.
- Each token is either a terminal definition with an optional caller-normalized
  `type`, or an `alias` pointing to another exact key in the same theme. Intermediate
  alias `type` fields are ignored in favor of the resolved terminal token's `type`.
  Two or more aliases may resolve to the same terminal token.
- `usages`: array of referring usage locations (`file`, positive safe integer `line`,
  exact token `key`). Identical usage coordinates are deduplicated; unreferenced
  tokens are ignored.

No CSS, theme syntax, fallback, inheritance across themes, token values, or
cross-theme aliases are inferred. Token values are never accepted in the contract,
copied or returned, and input objects are never mutated.

## Resolution and diagnostics

For each deduplicated usage ordered deterministically by `(file, line, key)`:

- If `referenceTheme` is absent from `themes`, emits `unknown-parity` with reason
  `missing-reference-theme`.
- Otherwise, follows `referenceTheme`'s own alias chain and then each other
  supported theme's alias chain in deterministic theme-name order.
- Emits `type-mismatch` when both `referenceTheme` and a target theme resolve to
  terminal tokens with declared types that differ (for example, `color` vs
  `dimension`).
- Emits `unknown-parity` with reason:
  - `missing-type`: terminal token has no declared `type`.
  - `missing-reference`: absent direct or aliased key in a `complete: true` theme.
  - `unknown-reference`: absent direct or aliased key in a `complete: false` theme.
  - `alias-cycle`: cycle detected in the theme's alias chain (reported even when
    `complete: false`).

When `referenceTheme` resolves to an unknown outcome for a usage, that outcome is
emitted once for `referenceTheme`, and each target theme's own unknown outcomes are
still emitted so cycles or gaps are not hidden. When both `referenceTheme` and a
target theme resolve cleanly to the same `type`, no diagnostic is emitted.

Output ordering is deterministic and independent of theme, token, or usage input
order.

## Input limits

- At most 500 themes.
- At most 20,000 total tokens.
- At most 5,000 usages.
- At most 1,024 characters per label or type string (non-empty after trim).
- At most 1,000,000 total label and type characters.
- At most 1,000,000 combined alias resolution steps.

Malformed, duplicate, or oversized inputs throw without producing partial results.
The helper performs no I/O.

## Evidence ceiling

Diagnostics carry `evidenceLevel: 'static_tool'` and `visualTestingClaimed: false`.
They are raw offline static diagnostics, not VisualGuard findings or provenance. The
existing VisualGuard model finding contract remains capped at `model_inferred`. A
trusted runtime must authenticate and bind inputs, verify inventory completeness,
execute the pinned helper offline or in a sandbox, and correlate results before
mapping independent evidence to at most `static_tool`. This helper does not assert
that Stylelint, rendering, screenshots, visual checks, live review, or sandboxed
tools ran.
