# SpecTrace Gherkin example domain contraction detection

`analyzeGherkinExampleDomainContractions` is an internal offline helper in
`@ctr/evidence` that builds on `analyzeGherkinExampleBindings` and reuses the
explicit outline and block correspondence pattern from
`gherkin-example-column-swap` to report when a matched `Examples` block keeps
the same row count while losing distinct exact values for a referenced input
placeholder.

## Supported input subset

The caller supplies:

- `before` and `after`: arrays of caller-parsed `GherkinExampleBindingOutline`
  objects for the two revisions.
- `authorizedTargets` and `inventoryComplete`: passed directly to
  `analyzeGherkinExampleBindings`. Extra fields on target objects are stripped
  and never emitted. Unauthorized targets are never reported. Ambiguous targets
  sharing `{ kind, identifier }` across multiple sources are omitted from
  `affectedRequirements`.
- `outlineCorrespondences` and `blockCorrespondences`: explicit stable mappings
  across revisions. Duplicate correspondence IDs or duplicate source/target
  locations are rejected.

No row correspondences are required because distinct exact values are compared
as sets within each matched block.

## Comparison rules

Each matched `Examples` block is evaluated independently after running
`analyzeGherkinExampleBindings` on both revisions:

- `binding_blocked`: emitted when either revision has `empty_examples`,
  `duplicate_column`, or `missing_placeholder_binding` on the matched block, or
  when any row in either revision is `ragged_row`. Blocked blocks are excluded
  from domain contraction diagnostics.
- `incomplete_mapping`: emitted when a correspondence references a missing
  outline or block, or when an outline or block lacks an explicit
  correspondence.
- **Per-block comparison**: values are not pooled across blocks. A value that
  disappears from one matched block is still reported as lost for that block
  even if it survives in another block of the same outline.
- **Harmless header reordering and row shuffling**: cell values are resolved by
  header name rather than column index, and row order is ignored when computing
  distinct exact values.
- **Unused columns**: headers not referenced by outline steps in both revisions
  are ignored.
- `domain_contraction`: emitted for a shared referenced placeholder when
  `beforeRowCount > 0`, `beforeRowCount === afterRowCount`, and
  `afterDistinctCount < beforeDistinctCount`. Reports the lost exact values and
  their contributing `beforeRowLines`, plus uniquely authorized trace
  references.

## Limitations

- Operates only on caller-parsed `GherkinExampleBindingOutline` structures; it
  does not parse raw `.feature` files.
- Compares exact strings only. It does not infer semantic equivalence, case
  folding, numeric normalization, or whitespace equivalence.
- Only flags constant-row-count blocks where distinct count strictly decreases.
  Replacing a value with a different value (preserving distinct count) or
  changing the row count is not reported as a domain contraction.
- Unlike `gherkin-example-column-swap`, this helper emits the lost exact cell
  values because reporting which values disappeared is its purpose; callers
  should only supply values permitted for the review context.
- All outputs remain capped at `model_inferred` and never imply that any
  scenario executed, passed, failed, or was verified in CI.

## Bounds and determinism

All input collections are bounded by `LIMIT = 10000`, and total per-column row
scans across compared blocks are bounded by `MAX_COLUMN_COMPARISONS = 50000`.
Exceeding these bounds throws `Invalid gherkin example domain contraction input`.
Diagnostics, `affectedRequirements`, `lostValues`, and `beforeRowLines` are
sorted deterministically regardless of input order.

## Rollback

This helper is internal and is not re-exported from `packages/evidence/src/index.ts`
or registered as a tool. Rolling it back requires only removing
`packages/evidence/src/gherkin-example-domain-contraction.ts`,
`packages/evidence/test/gherkin-example-domain-contraction.test.ts`, this note,
and its changeset entry.
