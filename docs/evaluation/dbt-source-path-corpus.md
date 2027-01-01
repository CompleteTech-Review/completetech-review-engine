# dbt source-path corpus v1

This offline synthetic corpus exercises `compareDbtSourceReachability` with retained
models that gain transitive reachability to sources already declared on both sides.
The versioned fixtures independently label model/source relationships and source
declaration changes as separate observation kinds. Cases cover a diamond with two
head routes, an added source declaration with no consumers, a rerouted relationship,
an unresolved node, and same-named models represented by distinct dbt IDs.

Run the focused replay from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-source-path-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test matches each expected observation to one actual observation within its
case, consuming labels once. Each relationship witness is checked against every
corresponding dependency edge in the head manifest and must begin at its model ID
and end at its declared source ID. An intentionally altered source label yields a
false positive and a miss. The declaration-only case scores one declaration change
and zero relationships, keeping declaration edits distinct from new consumers.

The four scoreable cases yielded 9 true positives, 0 false positives, and 0 false
negatives: precision is 9/9 = 1.00 and recall is 9/9 = 1.00. The unresolved-node
case is unavailable for scoring because the comparator reports uncertain retained
model reachability; it is excluded from both denominators. The result measures only
this small synthetic corpus and the graph comparator. It does not establish dbt SQL
semantics, behavior on external repositories, or an official evaluation floor.
