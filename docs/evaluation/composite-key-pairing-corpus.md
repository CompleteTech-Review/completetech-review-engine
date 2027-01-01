# Composite foreign key pairing corpus v1

`fixtures/evaluation/composite-key-pairing-corpus-v1/corpus.json` is a fictional,
offline fixture for `compareMigrationForeignKeyColumnOrder` in
`packages/evidence/src/migration-foreign-key-column-order.ts`. The comparator is
used unchanged. Each seeded remapping keeps the same three child columns and the
same three parent columns before and after, so the expected result depends on
which child column remains associated with which parent column.

The seven independently labeled cases cover:

- `one-sided-rotation`: only the referenced list rotates, changing all three
  pairings.
- `joint-permutation`: both lists are permuted together, preserving every
  association and producing no finding.
- `partial-swap`: two referenced columns exchange places while the third
  association remains unchanged.
- `same-name-distinct-schemas`: `app` and `archive` both use `fk_parent`; only
  the `app` identity has a changed pairing.
- `changed-target-table`: the target table changes, which this pairing
  comparator leaves to the separate target-table check.
- `ambiguous-identity`: a duplicate identity makes the comparison inconclusive.
- `incomplete-after-snapshot`: an incomplete after inventory cannot confirm a
  remapping.

The replay in `packages/evidence/test/composite-key-pairing-corpus.test.ts`
checks the exact case set, conclusive status, ordered before and after pairs,
qualified constraint identity, provenance, and migration locations. It matches
observations one to one within each case. A deliberately perturbed expected pair
produces two true positives, one false positive, and one false negative, showing
that both measures detect a bad label.

Run the replay locally with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/composite-key-pairing-corpus.test.ts --maxWorkers=1
```

Across the five conclusive cases, three remappings are expected and observed:
precision is **3/3 (1.00)** and recall is **3/3 (1.00)**. The ambiguous and
incomplete cases are reported as unavailable and excluded from both denominators.
The clean joint permutation and changed-target case are conclusive and have zero
expected remappings. These small synthetic fixture scores are not a DataGuard
quality floor and do not change an external dataset or CI gate.
