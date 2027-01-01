# Theme spacing ratio drift

`compareThemeSpacingRatios` is an internal offline `@ctr/evidence` helper that
compares proportional spacing ratios across named themes for explicitly declared
component token pairs between `before` and `after` inventories.

## Design

- Theme identity and usage attribution follow `design-token-state-distinction`:
  exact, case-sensitive theme names with `file` and `complete` flags, and explicit
  `{ component, numerator, denominator }` pairs with `{ file, line, key }` usages.
- Alias chains are resolved within each theme using a cycle check and a shared
  resolution step budget.
- Positive decimal spellings are parsed into bounded `BigInt` scaled integers and
  reduced to lowest terms (`p / q`) with Euclidean GCD. Equivalent decimal spellings
  such as `0.300`, `0.3`, and `.3` normalize identically without floating-point
  rounding.
- Within a single theme ratio, numerator and denominator must share the exact,
  case-sensitive unit. No unit conversion is performed.
- For each unordered pair of named themes whose ratios were equal in `before` and
  differ in `after`, the helper emits a `theme-spacing-ratio-drift` diagnostic with
  source snapshots and `orderPreserved`, even when both scales remain ordered.

## Uncertainty and bounds

Unresolvable conditions are returned in `uncertainty` instead of being treated as
equal or drifted: `unavailable-theme`, `incomplete-theme`, `unresolved-reference`,
`missing-unit`, `invalid-value`, `non-positive-value`, and `incompatible-units`.

Input limits are exported via `THEME_SPACING_RATIO_DRIFT_LIMITS` (themes, tokens,
pairs, label length, total characters, resolution steps, decimal length/digits, and
output caps with `truncated` / omitted counts). Malformed, duplicate, ambiguous, or
oversized inputs throw without returning partial results. Input objects are not
mutated.

## Limitations

- This helper does not parse CSS/JSON files, perform unit conversion (for example
  `rem` to `px`), render layouts, make rendering claims, or select a preferred
  design ratio.
- It stays internal to `packages/evidence/src/theme-spacing-ratio-drift.ts`, does
  not register new tools, and does not change public package exports.
- All outputs carry the `static_tool` evidence ceiling. Live tool-pack execution
  and CI wiring remain outside this offline module.

## Rollback

Remove `packages/evidence/src/theme-spacing-ratio-drift.ts`,
`packages/evidence/test/theme-spacing-ratio-drift.test.ts`,
`docs/architecture/theme-spacing-ratio-drift.md`, and
`.changeset/theme-spacing-ratio-drift.md`. Because no public exports, schemas, or
tool registrations are modified, rollback is a clean file removal.
