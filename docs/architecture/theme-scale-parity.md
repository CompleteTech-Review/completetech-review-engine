# Offline theme scale parity

`detectThemeScaleParityDrift` is an internal `@ctr/evidence` helper that compares the same
named numeric token scale across themes between two revisions (`before` and `after`) to
detect newly divergent ordering relative to a designated `referenceTheme`.

## Supported subset

Each input supplies:

- `referenceTheme`: exact, case-sensitive name of the theme used as the ordering baseline.
- `before` and `after` revisions containing:
  - `scales`: explicitly ordered token groups (`name`, `tokens`, and source `location`).
    Pair order comes solely from the array order of `tokens`; token names are never sorted,
    parsed or ranked.
  - `themes`: theme inventories keyed by exact, case-sensitive `name`, with a `file` label,
    `complete` flag and unique token entries. Each token carries a source `location` and
    either a resolved finite numeric `value` with a `unit`, or an `alias` targeting another
    exact key in the same theme.

For each scale whose definition matches identically across `before` and `after`, and for
each complete non-reference theme present in both revisions, the helper inspects every
adjacent declared pair `(tokens[i], tokens[i + 1])`:

- It computes the ordinal relation (`'lt' | 'eq' | 'gt'`) for the pair in both the
  reference theme and the compared theme on both `before` and `after`.
- Pairs whose ordering already differed from `referenceTheme` in `before` are ignored.
- Coordinated reordering across all themes (including `referenceTheme`) keeps the
  relations aligned and produces no mismatch.
- Different magnitudes that preserve the same ordinal relation produce no mismatch.
- Consistent different units across themes (for example, `px` in `light` and `rem` in
  `dark`) compare ordinal relations within each theme without converting units.
- When a pair previously matched `referenceTheme` in `before` and now differs in `after`,
  the helper emits a `theme-scale-order-mismatch` diagnostic with `kind`:
  - `'equal'`: the affected theme collapsed to equality while `referenceTheme` remained
    strictly ordered.
  - `'reversed'`: the affected theme reversed strict order relative to `referenceTheme`.
  - `'diverged'`: `referenceTheme` remained equal while the affected theme became
    strictly ordered.

Each mismatch diagnostic preserves `comparatorVersion`, `referenceTheme`, the affected
`theme`, `scaleLocation` (`before` and `after`), and both resolved endpoint locations
(`file`, `line`), terminal keys, values, units, relations and `delta`
(`upper.value - lower.value`) for both themes on both revisions.

## Unassessed cases

Cases that cannot be safely compared are returned separately in `unassessed` rather than
as mismatches:

- `changed-scale-definition`: scale exists in only one revision, or its token list or
  order changed between `before` and `after`.
- `missing-reference-theme`: `referenceTheme` is absent from either revision or marked
  `complete: false`.
- `incomplete-theme`: a non-reference theme is absent from either revision or marked
  `complete: false`.
- `missing-token`: a declared scale token key is absent from a theme.
- `unresolved-alias`: an alias chain targets a missing key or forms a cycle, or a
  terminal token lacks a resolved finite numeric value.
- `missing-unit`: terminal numeric token lacks a `unit`.
- `incompatible-units`: adjacent endpoints within a theme do not share the same exact,
  case-sensitive `unit`, or the unit changed between `before` and `after`.

No design thresholds, unit conversions, CSS unit allowlists, CSS parsing, rendering or
pixel equivalence checks are performed.

## Bounds and determinism

Input limits (`THEME_SCALE_PARITY_LIMITS`) mirror `DESIGN_TOKEN_SCALE_ORDER_LIMITS`:

- At most 200 scales per revision and 500 tokens per scale.
- At most 200 themes per revision, 10,000 tokens per theme and 20,000 total tokens per
  revision.
- At most 512 characters per label or unit string (non-empty after trim) and 1,000,000
  total label/unit characters.
- At most 100,000 combined alias resolution steps.

Malformed, duplicate, non-finite or oversized inputs throw without producing partial
results. Input objects are never mutated.

Output lists are sorted deterministically independent of input order and capped at 1,000
`mismatches` and 1,000 `unassessed` entries. When capped, `truncated` is `true` and
`omittedMismatches` / `omittedUnassessed` report how many sorted tail entries were dropped.

## Evidence ceiling

This helper stays internal to `packages/evidence/src/theme-scale-parity.ts` and is not
exported from the package entry point. It returns raw offline diagnostics and does not
assign an evidence level.
