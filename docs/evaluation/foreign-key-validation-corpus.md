# DataGuard foreign key validation corpus v1

`fixtures/evaluation/foreign-key-validation-corpus-v1/corpus.json` contains six
versioned fictional before/after inventory comparisons for
`compareMigrationForeignKeyValidation`. Expected diagnostics are written in the
fixture independently of comparator output. Cases cover three retained composite
foreign keys losing validation, an unchanged unvalidated control, identical
constraint names on different tables, changed source and target columns, a
correction that restores validation, unknown validation metadata, an incomplete
inventory, and an action-only change.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/foreign-key-validation-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay requires unique case IDs and matches every complete-case diagnostic
one to one by its full structured identity. It also mutates one expected table
identity and verifies that scoring reports one miss and one extra. On the local
corpus, the five conclusive comparisons produce four true positives, zero extras
and zero misses (precision 1, recall 1); the remaining one incomplete comparison
is counted separately as inconclusive and contributes no inferred diagnostics.
Unknown validation metadata is a distinct `foreign-key-validation-unknown`
diagnostic. An action-only fixture produces an action diagnostic through the
action comparator while the validation comparator reports no validation evidence.

These counts describe only the six synthetic inputs and the comparator's
caller-normalized inventory contract. They do not establish input provenance,
database state, broader DataGuard quality, a quality threshold or a release gate.
External evaluations and release policy remain unchanged.
