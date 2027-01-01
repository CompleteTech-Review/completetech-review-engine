# SpecTrace Gherkin examples header reorder detection

`analyzeGherkinExamplesHeaderReorders` is an internal offline helper in
`@ctr/evidence` that builds on `analyzeGherkinExampleBindings` to detect
`Scenario Outline` edits that rotate three or more `Examples` headers in a
single cycle while leaving body cells in their previous column positions. It
complements the existing pairwise column swap check
(`analyzeGherkinExampleColumnSwaps`).

## Supported input subset

The caller supplies:

- `before` and `after`: arrays of caller-parsed `GherkinExampleBindingOutline`
  objects for the two revisions.
- `authorizedTargets` and `inventoryComplete`: passed directly to
  `analyzeGherkinExampleBindings`. Extra fields on authorized targets are
  stripped and never emitted. Unauthorized or ambiguous targets (sharing
  `{ kind, identifier }` across multiple sources) are omitted from
  `affectedRequirements` and counted in `summary.unresolvedTargetCount`.

The helper does not parse raw Gherkin feature files and does not execute any
scenario.

## Matching and comparison rules

1. **Unambiguous retained identities**: outlines are matched by
   `(path, name)`, and `Examples` blocks within a retained outline are matched
   by `name` (with a single unnamed block allowed per outline). Duplicate
   identities in either revision emit `ambiguous_identity` and are not
   compared.
2. **Binding validation**: `analyzeGherkinExampleBindings` runs on both
   revisions. Any retained block with `empty_examples`, `duplicate_column`,
   `missing_placeholder_binding`, or `ragged_row` emits `binding_blocked` and
   is excluded from rotation detection.
3. **Header set and row count**: only retained blocks with the same set of
   unique headers and equal row counts are compared.
4. **Cycle decomposition**: the header-position permutation is decomposed into
   disjoint cycles. Length-1 (unchanged) and length-2 (pairwise swap) cycles are
   excluded; cycles of length 3 or more are canonically rotated to start at the
   lexicographically smallest header name.
5. **Referenced placeholders**: only placeholders referenced in steps of both
   revisions are considered for `affectedPlaceholders`. Cycles consisting solely
   of unused columns are ignored.
6. **Row inventory and multiplicity**: for each cycle, each row is projected as
   `(cyclePositionalCells, nonCycleKeyedCells)` and compared as a multiset
   between revisions. This preserves row multiplicity, tolerates reordered rows,
   ignores harmless simultaneous moves in unrelated columns, and rejects blocks
   whose row inventories or multiplicities changed.
7. **Effective substitution change**: the multiset of substituted values for
   `affectedPlaceholders` is compared between revisions. Repeated equal values
   or cyclic-symmetric row sets that leave effective substitutions unchanged are
   ignored.

Diagnostics expose only locations (`path`, outline/block lines, `stepLines`),
cycle headers, affected placeholder names, counts, and uniquely authorized
requirement identities. Cell contents are never emitted.

## Limitations and evidence level

- Only detects edits where three or more headers form a single cycle and body
  cells remain in their previous column positions; pairwise swaps remain
  covered by `analyzeGherkinExampleColumnSwaps`.
- Does not compare added, removed, or ambiguously identified outlines or
  blocks, and does not compare blocks whose row counts or non-cycle keyed cell
  inventories changed.
- Relies on caller-parsed outlines, placeholder lists, and trace references;
  parsing raw `.feature` files is outside this helper's scope.
- A `header_rotation` diagnostic is **not** a failed test result. All outputs
  remain capped at `model_inferred` and never imply that any scenario was
  executed, passed, failed, or verified in CI.
