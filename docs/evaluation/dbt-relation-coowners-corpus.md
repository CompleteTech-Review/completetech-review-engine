# dbt relation co-owners corpus v1

The [synthetic corpus](../../fixtures/evaluation/dbt-relation-coowners-corpus-v1/corpus.json)
replays `detectDbtModelAliasCollisions` 1.0.0 on 11 before and after inventories.
The labels identify each new pair by its two stable, package-qualified model IDs
and its exact `(database, schema, identifier)` tuple.

| Change                                                                  | New pairs |
| ----------------------------------------------------------------------- | --------: |
| A third owner joins an existing pair                                    |         2 |
| Both owners move together from the legacy schema to sales               |         1 |
| Three models converge from distinct relations                           |         3 |
| A disabled model becomes enabled                                        |         1 |
| Two distinct relations with the same dotted spelling each gain an owner |         2 |

The other six cases expect no new pairs. An existing pair stays together or
splits apart. Disabled and ephemeral models cannot own a relation. Two null
identifiers remain unresolved even when their databases and schemas match.
The last case distinguishes quoted components and preserves their boundaries.

For example, `["warehouse.sales", "daily", "\"Orders\""]` and
`["warehouse", "sales.daily", "\"Orders\""]` both display as
`warehouse.sales.daily."Orders"`. Swapping the tuples between the two labeled
pairs produces two extras and two misses.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-relation-coowners-corpus.test.ts test/dbt-model-alias-collisions.test.ts --maxWorkers=1 --reporter=verbose
```

The suite checks the labels independently by comparing every unordered pair of
eligible models after each change. It looks up each ID in the prior inventory
and excludes the pair only if both already owned that exact tuple. Reversing
either or both inventories must preserve the full result, including ordering,
`model_inferred` attribution and zero omitted pairs. An additional 121 comparisons
use every combination of the 11 after inventories as starting and ending states.
These checks and the deliberately changed labels are excluded from the score.

Each observed pair can consume one matching label in its own case. The local
replay measured **9 true positives, 0 extras and 0 misses**. Precision was
**9/9 = 1.00** across reported pairs and recall was **9/9 = 1.00** across
labeled pairs. Changing the package of `model.west.orders` in the three-way
labels leaves one correct pair, two extras and two misses. Precision and recall
for that case both fall from 3/3 to 1/3.

The [helper](../architecture/dbt-model-alias-collisions.md) uses caller-supplied
relations. This offline replay runs no dbt commands and checks no warehouse state.
It measures only the helper on these fixtures. External corpus evaluation,
DataSteward quality floors and release gates remain outside its scope.
