# DataGuard enum column replacement corpus v1

The [local fixture](../../fixtures/evaluation/enum-column-replacement-corpus-v1/corpus.json)
contains ten fictional migration comparisons for
[`compareMigrationEnumColumnFit`](../architecture/migration-enum-column-fit.md).
Run the [Vitest replay](../../packages/evidence/test/enum-column-replacement-corpus.test.ts)
from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/enum-column-replacement-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## What the cases measure

Both enum declarations survive unchanged in each replacement case. The parcel
columns exchange types that share `pending`. The dispatch column loses `packed`
and `shipped`, while the return column loses `received`. A second exchange swaps
`retail.status` and `wholesale.status` between identically named `orders.state`
columns. One loses `Ready` and the other loses `ready`. A third case switches
only one of two ticket columns that shared a type.

Four controls yield no column diagnostics. They cover a superset replacement,
an equivalent replacement with reordered labels, reordering the original type,
and removing `retired` from that type without changing the column assignment.
Only [`compareMigrationEnumLabels`](../architecture/migration-enum-label-loss.md)
reports the last removal. Global type diagnostics are checked separately and
never enter the column score.

## Local results

The replay matches each observation to one independently written expectation
within its case. A match requires the diagnostic code, fully qualified column,
old and new enum identities, sorted lost labels and exact source references
sorted by path and then line number. Each affected column counts once, even
when it loses multiple labels.

| Replay                                       | True positives | False positives | False negatives | Precision | Recall |
| -------------------------------------------- | -------------: | --------------: | --------------: | --------: | -----: |
| Seven conclusive cases                       |              5 |               0 |               0 |      1.00 |   1.00 |
| Schema exchange with one wrong label         |              1 |               1 |               1 |      0.50 |   0.50 |
| Parcel exchange with a duplicate expectation |              2 |               0 |               1 |      1.00 |    2/3 |

The last two rows deliberately alter expectations in memory. Changing a column
schema, either enum schema or a source line also produces one extra and one miss.
Three unresolved cases are excluded from both metrics and the clean count.
Missing original and replacement definitions each raise `missing enum definition`.
An incomplete snapshot raises `incomplete inventory` despite a visible switch.

These results apply only to the supplied inventories. The replay runs offline
without parsing SQL or inspecting stored rows. External evaluations, the DataGuard
quality floor and CI policy remain unchanged. The owner decides the floor and
regression policy.
