# DataGuard foreign key component fit corpus v1

The [fixture](../../fixtures/evaluation/foreign-key-component-fit-corpus-v1/corpus.json)
compares nine fictional migrations against one baseline. Each revision declares
each child column once. Both comparators use the same two retained `MATCH FULL`
keys on `sales.orders`, with pairs aligned in declaration order.

| Constraint           | Child columns                         | Parent columns                      |
| -------------------- | ------------------------------------- | ----------------------------------- |
| `orders_customer_fk` | `tenant_id, customer_id, region_code` | `crm.customers(tenant, id, region)` |
| `orders_depot_fk`    | `depot_id, tenant_id`                 | `inventory.depots(id, tenant)`      |

Changing only `customers.id` breaks type compatibility at zero-based position 1.
Tightening only `customer_id` leaves `tenant_id` and `region_code` nullable, but
`MATCH FULL` now prevents the all-null tuple. A combined case breaks the type
pair at position 2 while tightening `customer_id`. Changing the shared
`tenant_id` produces separate findings at positions 0 and 1 with different
remaining nullable columns. Tightening every member and changing both sides to
compatible types are separate clean controls.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/foreign-key-component-fit-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The [test](../../packages/evidence/test/foreign-key-component-fit-corpus.test.ts)
matches each diagnostic to one independently written label within its case and
comparator. Exact equality covers the code, qualified identity, ordered columns,
sorted source locations and all comparator-specific fields. Type labels include
the position, column pair and both revisions' types and groups. Nullability
labels distinguish tightened columns from remaining nullable members.
Substituting the other key's position or remaining members costs one miss and
one extra. Each comparison also checks validator version `1.0.0` and the
`static_tool` evidence limit.

| Comparator                                                                  | Complete cases | Inconclusive cases | True positives | Extras | Misses |  Precision |     Recall |
| --------------------------------------------------------------------------- | -------------: | -----------------: | -------------: | -----: | -----: | ---------: | ---------: |
| [Type fit](../architecture/migration-foreign-key-type-fit.md)               |              6 |                  3 |              4 |      0 |      0 | 4/4 = 1.00 | 4/4 = 1.00 |
| [Composite nullability](../architecture/migration-composite-nullability.md) |              8 |                  1 |              5 |      0 |      0 | 5/5 = 1.00 | 5/5 = 1.00 |

Only conclusive comparisons contribute to precision and recall. Two complete
inventories lack a type group. The replay checks `missing-type-group` for
`depot_code` at depot position 0 and for `region_domain` at customer position 2.
The latter case also checks the known mismatch at position 1 and excludes it
from type totals. Both cases still count for nullability. An incomplete after
inventory leaves both comparisons unscored.

These measurements cover only the synthetic declarations and supplied type
groups. The replay runs offline without SQL parsing or database access.
External evaluation in `completetech-review-evals`, a DataGuard quality floor
and a regression gate remain open for the evaluation owners.
