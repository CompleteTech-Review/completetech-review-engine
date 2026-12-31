# Offline design token scale order reversals

`detectDesignTokenScaleReversals` is an internal `@ctr/evidence` helper that detects
ordering reversals in explicitly ordered design token scales between two revisions
(`before` and `after`) without prescribing a design system or deriving order from token
names.

## Supported subset

Each revision supplies:

- `scales`: explicitly ordered token groups (`name`, `tokens`, and source `location`).
  Pair order comes solely from the array order of `tokens`; token names are never sorted,
  parsed or ranked.
- `themes`: theme inventories keyed by exact, case-sensitive `name`, with a `file` label,
  `complete` flag and unique token entries. Each token carries a source `location` and
  either a resolved finite numeric `value` with a `unit`, or an `alias` targeting another
  exact key in the same theme.

For each scale whose definition matches identically across `before` and `after` and for
each complete theme present in both revisions, the helper inspects every adjacent pair
`(tokens[i], tokens[i + 1])`:

- When `before.lower.value < before.upper.value` (strictly increasing) and
  `after.lower.value === after.upper.value`, it emits a `scale-order-reversal` diagnostic
  with `kind: 'equal'`.
- When `before.lower.value < before.upper.value` and
  `after.lower.value > after.upper.value`, it emits a `scale-order-reversal` diagnostic
  with `kind: 'reversed'`.
- Proportional resizes and other edits that keep `after.lower.value < after.upper.value`
  produce no diagnostic.
- Pairs that were not strictly increasing in `before` (`lower >= upper`) are ignored.

Each reversal diagnostic preserves `scaleLocation` (`before` and `after`) and both
resolved endpoint locations (`file`, `line`), terminal keys, values, units and `delta`
(`upper.value - lower.value`).

## Unassessed cases

Cases that cannot be safely compared are returned separately in `unassessed`:

- `changed-scale-definition`: scale exists in only one revision, or its token list or
  order changed between `before` and `after`.
- `incomplete-theme`: theme is absent from either revision or marked `complete: false`.
- `unresolved-alias`: token key is missing, an alias chain targets a missing key or forms
  a cycle, or a terminal token lacks a resolved finite numeric value.
- `missing-unit`: terminal numeric token lacks a `unit`.
- `incompatible-units`: adjacent endpoints do not share the same exact, case-sensitive
  `unit`, or the unit changed between `before` and `after`.

No unit conversion, CSS parsing, rendering or pixel equivalence is performed.

## Bounds and determinism

Input limits (`DESIGN_TOKEN_SCALE_ORDER_LIMITS`):

- At most 200 scales per revision and 500 tokens per scale.
- At most 200 themes per revision, 10,000 tokens per theme and 20,000 total tokens per
  revision.
- At most 512 characters per label or unit string (non-empty after trim) and 1,000,000
  total label/unit characters.
- At most 100,000 combined alias resolution steps.

Malformed, duplicate, non-finite or oversized inputs throw without producing partial
results. Input objects are never mutated.

Output lists are sorted deterministically independent of input order and capped at
1,000 `reversals` and 1,000 `unassessed` entries. When capped, `truncated` is `true` and
`omittedReversals` / `omittedUnassessed` report how many sorted tail entries were dropped.

## Evidence ceiling

This helper stays internal to `packages/evidence/src/design-token-scale-order.ts` and is
not exported from the package entry point. It returns raw offline diagnostics and does not
assign an evidence level.
