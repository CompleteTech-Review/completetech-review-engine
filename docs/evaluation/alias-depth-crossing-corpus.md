# VisualGuard alias depth crossing corpus v1

[The v1 corpus](../../fixtures/evaluation/alias-depth-crossing-corpus-v1/corpus.json)
contains six synthetic revision pairs for
[`compareDesignTokenAliasDepth`](../architecture/design-token-alias-depth.md).
The expected diagnostics are literal labels authored independently by counting
alias edges from each usage to its terminal token.

| Case ID                   | Expected result                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared-suffix-one-theme` | Only light crosses the cap of 2. The two button usages and the panel usage go from 2 to 4 edges. The direct surface usage goes from 1 to 3. |
| `reaches-cap-exactly`     | The outline grows from 1 to 2 edges, meeting the cap of 2.                                                                                  |
| `unchanged-over-cap`      | The caption stays at 2 edges with a cap of 1.                                                                                               |
| `repaired-chain`          | The caption drops from 2 edges to the cap of 1.                                                                                             |
| `cycle-after`             | Two usages encounter an `alias-cycle` after the change. They repeat different keys, `surface` and `paper`.                                  |
| `incomplete-theme-before` | The earlier dark inventory reports `incomplete-theme`. Its apparent increase from 1 to 2 edges cannot establish a crossing.                 |

In the first case, the light theme replaces `surface → paper` with
`surface → canvas → neutral → paper`. The terminal stays the same.
The dark theme retains `surface → ink` at the same four usage coordinates.
All four dark usages and the three clean cases must produce no diagnostics.

## Results

Vitest checks the exact set of unique IDs and matches each diagnostic once
within its case. A match requires the code, theme name and file, usage file,
line and key, plus the cap, both depths and both terminal keys for a crossing.
An unresolved chain must match its reason, revision side and reference when
present. The suite also checks input immutability and reverses theme, token
and usage order to verify stable output.

Across the four scored cases, 4 true positives, 0 extras and 0 misses give
**precision 4/4 = 1 and recall 4/4 = 1**. The two unavailable cases account
for 3 separately matched `unresolved-chain` diagnostics (2 usages in one cycle
and 1 usage in an incomplete theme), with 0 extras and 0 misses. They contribute to neither
crossing denominator.

Changing the expected button line from 12 to 28 duplicates another label.
Only one label can claim the line 28 diagnostic. This leaves 3 matches, 1
miss and 1 extra, giving precision and recall of 3/4.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/alias-depth-crossing-corpus.test.ts --maxWorkers=1
```

These measurements apply only to the offline comparator on the supplied
inventories. They establish no rendering impact or live VisualGuard quality.
The external dataset, per-agent quality floor and CI gate remain unchanged.
