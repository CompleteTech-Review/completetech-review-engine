# Virtual grid boundary corpus v1

`fixtures/evaluation/virtual-grid-boundaries-v1/corpus.json` replays the
AccessFirst normalized grid range evaluator with hand-labeled source locations,
ARIA rule mappings and affected dimensions. It includes two grids with the same
cell coordinates but different declared bounds, inclusive row and column spans
crossing the final edge, a cell that exactly fits, a cell exceeding both axes,
a dynamic row total with a known overflowing column, unresolved ownership, and a
confirmed observation outside changed lines. Tool provenance is pinned to the
executed `grid-lint` 1.0.0 mapping.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/virtual-grid-boundaries.test.ts --maxWorkers=1 --reporter=verbose
```

The hand-labeled replay has four conclusive findings: four one-to-one matches,
zero extras and zero misses (precision 1.00, recall 1.00). Two observations are
indeterminate (one unresolved grid owner and one cell on a grid with an unknown
row total); they are reported separately and excluded from both denominators.
One confirmed out-of-range observation is outside changed lines and is counted as
unchanged. An alternate label placement with the same four-finding total but a
different source and dimension scores three matches, one extra and one miss
(precision 0.75, recall 0.75), so total counts alone cannot pass attribution.

Before this corpus, `aria-grid-coordinate-ranges.test.ts` already exercised
exact boundaries, inclusive overflow, virtualized dimensions, explicit grid
ownership and changed-line filtering. This replay adds independently stored
source and axis labels plus a measured, one-to-one attribution check. The score
measures only this synthetic normalized corpus and does not execute a linter or
source extractor, establish a quality floor, alter external corpora, or approve
an owner-controlled evaluation threshold.
