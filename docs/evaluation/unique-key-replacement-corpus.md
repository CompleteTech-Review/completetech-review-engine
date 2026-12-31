# DataGuard unique key replacement corpus v1

The six synthetic migration inventory pairs in
`fixtures/evaluation/unique-key-replacement-corpus-v1/corpus.json` replay the
unique constraint addition and weakening analyzers against the same before and
after inventories. They cover a wider replacement (new declaration and lost old
guarantee), a narrower key, multiple candidate keys with one preserving the old
guarantee, a pure column reorder and rename, same-named tables in separate
schemas, a removed table, and an incomplete inventory. Each diagnostic is labeled
with the migration source path and line.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/unique-key-replacement-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Expected addition and weakening labels are stored independently in the corpus.
The test matches complete diagnostics one to one, including schema, table,
columns, code and source attribution. Across the fixture, the addition analyzer
reports five new declarations and one incomplete-inventory diagnostic, all six
matching their labels (precision 1, recall 1). The weakening replay records
three true positives, no extras and no misses (precision 1, recall 1). A check also verifies that the wider-key case reports
its declaration addition and lost old guarantee separately; the new declaration
does not cancel the weakening. The scoring control shows that a spurious or
incorrectly attributed result is an extra and a miss, so it fails replay.

These are measurements on this six-case synthetic corpus and the current offline
comparators. They do not set a production threshold or establish a per-agent
quality floor. External corpora and production evaluation remain open for the
owner and evaluation-harness work. No database is run: inventories are fixture
data, and the analyzers only compare normalized declarations.
