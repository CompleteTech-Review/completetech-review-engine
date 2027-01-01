# VisualGuard scale order reversals corpus v1

[Five synthetic PRs](../../fixtures/evaluation/scale-order-reversals-v1/corpus.json)
exercise the internal [scale order comparator](../architecture/design-token-scale-order.md).
Each PR supplies before and after inventories and an independently written expected
result. The spacing scale declares `sm → md → lg` even though the theme files list
`lg` first. Values below follow scale order and use pixels.

| PR                        | Change                                                      | Expected result                                                                           |
| ------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `dark-tie-and-inversion`  | Dark goes from 4, 8, 16 to 12, 12, 10. Light scales by 1.5. | Dark ties at `sm → md` and reverses at `md → lg`. Both pairs resolve `md` through `base`. |
| `light-inversion`         | Light goes from 6, 12, 24 to 14, 12, 24. Dark doubles.      | Only light reverses at `sm → md`.                                                         |
| `proportional-resize`     | Light scales by 1.5 and dark doubles.                       | Both themes stay strictly increasing.                                                     |
| `preexisting-tie`         | Light goes from 6, 6, 24 to 9, 9, 24.                       | The existing tie produces no new reversal.                                                |
| `unresolved-middle-alias` | Dark `md` now points to a missing key.                      | Both adjacent pairs are unassessed.                                                       |

Run from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/scale-order-reversals-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Vitest compares the entire result for each PR, including diagnostic order,
unassessed records, comparator version and truncation counts. The score matches
each reversal once by PR ID and full witness. That includes the theme, scale,
ordered keys, kind, source locations, terminal keys, values, units and deltas
on both revisions. The two unassessed pairs are checked separately and excluded
from scoring.

The focused run measured **3 true positives, 0 false positives and 0 misses**.
Precision and recall were both **3/3 = 1.00**. Changing just the expected
light inversion's lower value from 14 to 15 produced one extra and one miss,
reducing both metrics to 2/3. A duplicate observation cannot use a label from
another PR.

This offline check covers one declared scale in synthetic inventories. It does
not measure extraction, rendering, real PR prevalence or end-to-end VisualGuard
quality. The companion evaluation corpus, owner-set quality floors and manifest
or prompt regression gates are outside this evaluation.
