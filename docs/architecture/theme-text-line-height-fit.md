# Offline theme text line-height fit comparison

`compareThemeTextLineHeightFit` is an internal `@ctr/evidence` helper that
compares resolved `font-size` and `line-height` design-token pairs for
typography styles across two snapshots (`before` and `after`).

It joins caller-supplied `font-size` and `line-height` usages by exact
`(theme, styleId)`, resolves explicit single-parent theme inheritance
(`inherits`) and alias chains within that theme scope, and uses exact `BigInt`
decimal arithmetic to detect when a style's resolved line box is smaller than
its resolved font size.

## Semantics

- **Unitless multipliers** (`line-height` without a `unit`) are multiplied
  exactly by the resolved `font-size` decimal value in the font size's unit.
- **Length values** (`line-height` with a `unit`) are compared directly against
  `font-size` only when both share the exact same unit string; no unit
  conversion is assumed.
- **Exact equality** (`resolvedLineBox === fontSize`) is treated as `equal`, not
  `below`.
- **Pre-existing compression** (`before` and `after` both `below`) is labeled
  `preexisting`; transitions from `equal` or `above` to `below` are labeled
  `new`.
- **Alias targets and source locations** are preserved on both findings and
  inconclusive diagnostics.

## Evidence ceiling and non-claims

All outputs carry `evidenceLevel: 'static_tool'` and
`visualTestingClaimed: false`, matching VisualGuard's Tier 0 evidence ceiling.
Diagnostics describe a design-token relationship only. They do not assert text
clipping, browser layout measurements, rendered screenshots, or conformance to a
design standard.

Incomplete comparisons—including missing or incomplete themes, theme
inheritance cycles, missing or ambiguous property usages, unresolved aliases,
alias cycles, missing values or units, incompatible units, non-positive font
sizes, and negative line heights—are emitted in `inconclusive` rather than
treated as passing.

## Limits and bounds

- At most 500 themes per revision.
- At most 10,000 tokens per theme and 20,000 total tokens per revision.
- At most 5,000 usages per revision.
- At most 1,024 characters per label, 64 characters per decimal string, and
  1,000,000 total label characters.
- At most 1,000,000 combined alias resolution steps and inheritance depth 64.
- Output arrays are capped at 2,000 findings and 2,000 inconclusive entries,
  with `truncated`, `omittedFindings`, and `omittedInconclusive` reported.

Structurally invalid, duplicate, or oversized inputs throw without producing
partial results. The helper performs no I/O, is not exported from
`@ctr/evidence`, and is not wired into live review execution.
