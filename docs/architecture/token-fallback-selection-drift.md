# Offline design token fallback selection drift

`compareTokenFallbackSelectionDrift` is an internal `@ctr/evidence` helper. It
compares effective fallback selection across two caller-normalized revisions
(`base` and `head`) using `evaluateDesignTokenFallbacks`. It does not modify
public package exports.

## Matching and identity

Each usage carries a caller-supplied `id` alongside its theme, file, line,
primary key, and fallback chain. Usages are matched across revisions by the
exact `(theme, id)` pair, so a moved source line still compares the same usage
within its theme while identical `id` values in different themes remain isolated.

Duplicate `(theme, id)` pairs within the same revision are rejected with
`duplicate usage identity`. Usages present in only one revision are ignored.

## Classification

Both revisions are evaluated independently via `evaluateDesignTokenFallbacks`.
When both sides match, the comparator assigns:

- `fallback-substituted`: the primary remains unavailable on both sides and
  selection switches between two different fallback references, or between a
  reference fallback and a literal fallback.
- `primary-lost`: the primary resolved in `base` and is no longer available in
  `head` (fell back or exhausted).
- `primary-restored`: the primary was unavailable in `base` and resolves in
  `head`.
- `chain-exhausted`: a fallback or literal fallback in `base` becomes
  `exhausted` in `head`.
- `fallback-recovered`: an `exhausted` chain in `base` resolves to a fallback
  or literal fallback in `head`.
- `uncertain`: either side is `uncertain` (including unknown themes, incomplete
  inventories, unknown references, or `unsupported` candidates encountered before
  the winner).

When both sides select the same fallback reference, no finding is emitted even
if `fallbackIndex`, `sourceFile`, or `sourceLine` shifted because unreachable
candidates were reordered. Unchanged `primary -> primary` and
`exhausted -> exhausted` outcomes emit no finding.

Because `evaluateDesignTokenFallbacks` intentionally omits literal values from
its output, literal-to-literal transitions are not reported as substitutions and
literal contents are never exposed.

## Output and evidence scope

Each finding includes the classification, theme, caller `id`, and both `base`
and `head` outcomes with source locations (`file`, `line`, `key`, optional
`themeFile`, and optional `fallbackIndex`, `sourceFile`, `sourceLine`, and
`reference`). Findings are sorted deterministically by serialized `[theme, id]`.

The report records `evidenceLevel: 'static_tool'` alongside
`comparatorVersion` and `evaluatorVersion`. This is offline static-tool
evidence over caller-normalized snapshots only. It does not execute CSS, render
styles, verify browser fallback semantics beyond the normalized chain, or make
any visual equivalence claim.

## Input limits

- At most 5,000 usages per revision (plus all limits enforced by
  `evaluateDesignTokenFallbacks`).
- Caller `id` values are non-empty trimmed strings up to 1,024 characters.
- At most 1,000,000 combined `id` characters across both revisions.
- Duplicate `(theme, id)` entries within a revision are rejected.
