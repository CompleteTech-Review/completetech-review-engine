# AccessFirst grid span corpus v1

This local synthetic corpus evaluates `evaluateAriaGridCoordinateRanges` against
independently authored labels for caller-normalized ARIA grid cell observations
and changed-line windows. The eight stable cases cover:

- `row-span-overflow`: a row span ending one position past a known row total.
- `column-span-overflow`: a column span ending one position past a known column total.
- `exact-boundary-spans`: inclusive row and column spans ending exactly on known totals.
- `second-grid-different-dimensions`: two grids with different dimensions in one case, with an overflow attributed only to `summary-grid`.
- `corrected-head`: the overflowing spans corrected to end on known totals.
- `unchanged-outside-diff`: overflowing spans on lines outside `changedFiles`, counted as unchanged.
- `virtualized-unknown-totals`: a grid whose row and column totals are `-1`, counted as inconclusive rather than overflow.
- `unresolved-grid-ownership`: an observation with `gridId: null`, counted as inconclusive rather than overflow.

Because `evaluateAriaGridCoordinateRanges` returns `AriaRuleDiagnostic` entries
without a `gridId` field, the test harness keeps every input observation site
`(rule, path, line)` unique per case and attributes each returned diagnostic
back to its declared `gridId` before comparing full labels.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/grid-span-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run scores matches one to one and checks rule, source location, grid
attribution, mapping status, finding type, WCAG criteria, and Tier 0 static-tool
evidence. On this corpus it produces 3 true positives, 0 false positives,
0 misses, precision 1.00, and recall 1.00. Changing one expected label's
`gridId` from `summary-grid` to `primary-grid` verifies that a mismatch produces
1 miss and 1 extra (2 true positives, precision and recall `2 / 3`).

This note covers only normalized synthetic inputs. It does not run a browser,
DOM inspector, or accessibility linter; does not authenticate execution
provenance; does not modify external datasets; and does not set or enforce
release thresholds or a per-agent quality floor. The companion evaluation
repository and owner decisions on evaluation floors remain open.
