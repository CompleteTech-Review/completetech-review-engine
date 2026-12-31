# Browser fallback chain corpus v1

The synthetic cases in `fixtures/evaluation/browser-fallback-chain-corpus-v1/corpus.json`
exercise the offline browser feature fallback checker with explicit support table
revisions and fictional browser targets. They cover different viable fallback paths
for different targets, a path whose requirements are split across targets, a directly
supported primary feature, partial and flagged support, missing entries, conflicting
table entries, and an expected revision mismatch. No browser binaries, downloads,
live compatibility data, or model calls are used.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/browser-fallback-chain-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches compatibility-gap labels one to one by usage, fallback path, exact
target, and incompatible status. Four table-established gaps produce 4 true positives,
0 false positives, and 0 misses: fixture precision is 4/4 = 1 and recall is 4/4 = 1.
A deliberately wrong path label yields 0 true positives, 2 false positives, and 1
miss. Five unavailable labels are reported separately and excluded from scoring: the
partial, flagged, missing, and conflicting support cases, plus the stale-revision case.
They cannot establish a compatibility gap. The split-requirement case verifies that
support on different targets cannot be combined to claim a viable path.

These are measured fixture results for this bounded deterministic checker, not an
estimate of real browser compatibility or PlatformScout model quality. The evaluation
does not replay the corpus through the complete agent pipeline or establish live data
provenance. Existing quality floors and CI policy remain unchanged; any changes to
those targets or gates remain for their owners.
