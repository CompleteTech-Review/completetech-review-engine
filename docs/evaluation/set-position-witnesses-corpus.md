# ARIA set position witnesses corpus v1

This local synthetic corpus evaluates `detectAriaSetPositionCollisions` through
its existing internal entry point against independently written expected records
for normalized member observations and explicit rule mappings.

The eight cases cover:

- `three-way-collision`: three distinct visible members sharing position `2` in
  one set, supplied out of order to verify stable witness sorting and mapped
  source locations.
- `virtualized-gaps-clean`: visible members with position gaps (`1`, `4`, `10`)
  that produce no collision.
- `separate-hierarchy-levels-clean`: equal position `1` across separate
  hierarchy levels under one owner that produce no collision.
- `sibling-lists-clean`: equal positions `1` and `2` in sibling lists under
  different owners that produce no collision.
- `repeated-member-observation-clean`: repeated observations of one member at
  the same position that do not collide with themselves.
- `repeated-member-with-collision`: a repeated member colliding with another
  distinct member, retaining the canonical location chosen by
  `detectAriaSetPositionCollisions` (lexicographical order of the serialized
  `[path, line, column ?? 0]` key, so line `14` precedes line `9`).
- `incomplete-set-collision`: a collision in an incomplete set alongside one
  unresolved owner counted as `inconclusive`.
- `unmapped-rule-collision`: a collision whose rule has no mapping entry and
  stays `unmapped` with empty WCAG criteria.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/set-position-witnesses-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 9 true positives, 0 false positives, 0 misses,
precision 1.00 and recall 1.00 when scoring positive labels by case and exact
witness (counting duplicates once per match). Duplicating an actual witness
label scores 9 true positives, 1 false positive and 0 misses (precision 0.90,
recall 1.00). The negative control replaces one witness (`item-b` with `item-z`)
in `three-way-collision` and scores 8 true positives, 1 false positive and 1
miss (precision 8/9, recall 8/9).

This measures only exact output on this small synthetic normalized corpus. It
does not run an accessibility linter, inspect a DOM, resolve ownership or
visibility, verify provenance authentication, evaluate external corpora, or set
an owner quality floor or regression gate.
