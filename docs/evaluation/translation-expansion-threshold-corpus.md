# LocaleGuard translation expansion threshold corpus v1

Run the focused replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/translation-expansion-threshold-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The [seven synthetic cases](../../fixtures/evaluation/translation-expansion-threshold-corpus-v1/corpus.json) use
short names for keys identified by locale, namespace and exact path segments.
Each head appends one edge to its base. A null target denotes a dynamic reference.
The fixture records hand-authored root classifications, uncapped totals or
uncertainty reasons, and expected crossing paths before replay.

The test independently walks each small graph depth first in fixture order.
It records every path below the requested root, including duplicate paths and
each visit to a shared descendant. Each seeded addition preserves the reachable
key set. The labeled path must occur beyond the budget in that traversal and
match the path returned by `compareI18nextExpansionBudget`.

| Seeded root                                 | Budget | Exact base | Exact head | Reported head |
| ------------------------------------------- | -----: | ---------: | ---------: | ------------: |
| Repeated price under two row references     |      4 |          4 |          6 |             5 |
| Extra route through a shared count and unit |      7 |          6 |          9 |             8 |
| Checkout banner title                       |      1 |          1 |          2 |             2 |

The comparator reports at most `budget + 1`. A head exactly at the budget
and a base already over it both yield no new crossing. Of ten requested
roots, three cross and four are clean. The remaining three have a reachable
cycle or dynamic reference. They require a null estimate on each affected
side, the exact reason and no crossing. They receive no credit as clean
controls. Among identical banner titles, checkout crosses, profile stays
at the budget and preview remains uncertain.

The scorer consumes each expected crossing once, matching case ID, full root
identity, reported before and after totals, and the full path. The replay
measured 3 true positives, 0 false positives and 0 misses. Precision and
recall were both 3/3. Reassigning the checkout observation to profile produced
one extra and one miss, reducing both scores to 2/3. Duplicating one observation
instead reduced precision to 3/4 and left recall at 3/3.

This offline replay checks `static_tool` evidence on small normalized graphs.
It does not parse translations, measure runtime expansion or evaluate the
whole specialist. External evaluation, owner-approved quality targets and
regression gates remain separate work.
