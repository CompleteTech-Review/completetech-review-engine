# DataGuard index-prefix survival corpus v1

`fixtures/evaluation/index-prefix-survival-corpus-v1/corpus.json` is a versioned,
synthetic offline corpus replayed directly through
`compareMigrationIndexColumnOrder` from `@ctr/evidence`. Its eight required cases
cover an explicit rename with a stable appended suffix, a reversal after rename,
replacement and shortening on separate tables, an included-column-only edit, an
identically named index across schemas, an ambiguous rename, and an expression
key. The labels are authored in the fixture independently of comparator output.

The Vitest replay requires the exact case IDs and matches findings one to one by
case ID, qualified `(schema, table, name)` identity, optional renamed identity,
both ordered key sequences, and change kind. Source coordinates are asserted in a
separate check for each diagnostic. The four labeled findings produce 4 true
positives, 0 false positives, and 0 false negatives: local precision is 4/4
(1.00) and recall is 4/4 (1.00). The two clean controls produce no findings. The
two inconclusive controls produce four separately matched inconclusive
observations (ambiguous rename: three identities; expression key: one identity);
they are excluded from finding precision and recall. Replacing the expected key
sequence in the rename reversal label yields 0 true positives, 1 false positive,
and 1 false negative, demonstrating that a wrong label fails the match.

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/index-prefix-survival-corpus.test.ts --maxWorkers=1
```

## Scope and limitations

This is a small synthetic replay of caller-normalized inventories. Source
coordinates come from fixture inputs and are checked for attribution; this does
not validate SQL parsing or coordinate extraction. It makes no claim about live
DataGuard runs, database extraction completeness beyond supplied flags, query
plans, workload impact, measured performance, or external evaluation floors.
Production code, external evaluations, quality floors, and CI gates are
unchanged.
