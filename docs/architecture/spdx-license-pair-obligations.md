# Conditional atom pair coupling in SPDX expressions

`compareSpdxLicensePairObligations({ before, after, pairs })` is a package-private,
offline PolicyAudit helper for #570 (`CTR-E15-F21-T03`) and #573
(`CTR-E15-F21-T06`). For an explicit ordered pair `(first, second)` of distinct
license atoms, it detects when an expression change eliminates every alternative
that selects `first` without `second` while leaving `first` selectable. This
captures conditional coupling even when neither atom is globally mandatory—for
example, changing `MIT OR ISC` to `(MIT AND ISC) OR Apache-2.0` couples `MIT` to
`ISC` even though `Apache-2.0` alone remains an alternative.

The helper reports expression structure only. It makes no legal conclusion about
license obligations, compatibility, or approval.

## How it works

1. **Pair validation.** `pairs` must be a dense array of at most 256 distinct
   ordered `{ first, second }` entries with `first !== second`. Each atom must
   be a valid bare identifier or an indivisible `LICENSE WITH EXCEPTION` pair
   using the same identifier rules as license normalization.
2. **Inventory normalization.** Both `before` and `after` are passed to
   [SPDX grouping comparison](spdx-expression-grouping.md), which matches exact
   case-sensitive `(name, version)` identities, collapses duplicate canonical
   trees, and counts unmatched packages in `unmatchedCount`. Equal canonical
   trees are skipped because they always produce identical presence masks.
3. **Bounded presence evaluation.** For each changed package and ordered pair,
   an iterative post-order traversal computes a 4-bit presence mask over the
   four `(hasFirst, hasSecond)` states (`00`, `10`, `01`, `11`):
   - A `WITH` node is treated as a single indivisible atom distinct from its
     bare license identifier and from other exceptions.
   - `OR` combines child masks with bitwise union.
   - `AND` combines child masks via a precomputed 16×16 lookup table representing
     the union of selected atoms across alternatives.
   - This evaluates every node once in `O(nodes)` time and `O(1)` state per
     node, without expanding alternatives.
4. **Change rule.** A pair is reported when `firstWithoutSecondPossible` is
   `true` in `before`, `firstPossible` is `true` in `after`, and
   `firstWithoutSecondPossible` is `false` in `after`. Removing `first` or
   `second` does not report a coupling change. Results are sorted by
   `(name, version, first, second)` in UTF-16 code unit order.

## Limits and evidence

- Missing inventories return `status: 'inconclusive'` with
  `missing-inventory` diagnostics and `evidenceLevel: 'model_inferred'`.
- Ambiguous observations, unknown identifiers, and unsupported syntax keep the
  affected package in `inconclusive` without copying raw expressions.
- All outer inventory, catalog, expression, and canonical-node bounds come from
  [license normalization](license-expression-normalization.md) and
  [SPDX grouping comparison](spdx-expression-grouping.md).
- `evidenceLevel` is `static_tool` only when both sides assert `executed`;
  otherwise it stays `model_inferred`.
- The helper is not exported from `@ctr/evidence` and performs no I/O or tool
  execution. Labeled structural examples live in
  [`fixtures/evaluation/spdx-license-pair-obligations-v1.json`](../../fixtures/evaluation/spdx-license-pair-obligations-v1.json).
