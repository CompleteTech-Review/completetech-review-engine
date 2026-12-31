# dbt relationship retarget corpus v1

The [six synthetic PRs](../../fixtures/evaluation/relationship-retarget-corpus-v1/corpus.json)
supply normalized before and after observations, explicit test correspondence and
handwritten labels to [the relationship comparison helper](../architecture/dbt-relationship-test-retarget.md).
Both packages define `order_customer` on `orders.customer_id`.

| PR                        | Expected observation                                                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `same-named-packages`     | East changes the parent from `customers` to `accounts` and keeps `id`. West keeps `customers` and changes `id` to `external_id`.               |
| `cross-package-swap`      | East and west exchange `customers.id` parents. Only the parent package changes on each test.                                                   |
| `parallel-swap`           | Two renamed tests on the same east child column exchange `customers.id` and `accounts.legacy_id`. Explicit pairs survive reversed input order. |
| `rename-only`             | Both tests move and change names. Their targets stay unchanged and the PR is clean.                                                            |
| `disabled-on-either-side` | East is disabled before and west after. Neither edit counts. Re-enabling both reveals two changes.                                             |
| `unresolved-targets`      | A missing east parent ID before and a missing west field after yield two side-specific diagnostics and no retargets.                           |

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/relationship-retarget-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Each reported transition can consume one label within its PR. The key includes
both qualified test IDs, the qualified child model, its column and the previous
and current qualified parent IDs and fields. The replay also checks the path and
line on each side, `model_inferred` evidence and exact diagnostics. Diagnostics
are separate from transition counts.

The local replay matched all six transitions with zero extras and zero misses.
Precision was 6/(6+0) = 1.00 and recall was 6/(6+0) = 1.00. Exchanging only the
package qualifiers of the two test IDs, child models or parents in a two-change
PR preserved the count and all locations. Each trial yielded zero matches, two
extras and two misses, for precision and recall of 0/2.

These results measure the deterministic helper on supplied metadata. No dbt,
SQL, warehouse or external service runs. Full DataSteward evaluation in the
companion repository, an owner-approved quality floor and a regression gate
remain open.
