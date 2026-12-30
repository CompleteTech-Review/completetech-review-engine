# Clone component boundary corpus v1

`fixtures/evaluation/clone-component-boundary-corpus-v1/corpus.json` contains fictional, independently authored component ownership, paired synthetic clone reports, changed head lines, and exact expected detections. The replay calls `detectCloneComponentSpread` directly and never invokes jscpd. Its cases cover a newly connected component pair, expansion of an existing pair, growth across additional files, duplicate and reversed pair observations, unchanged within-component duplication, edits outside copied regions, a corrected head, and one incomplete report marked unavailable.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-component-boundary-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires exact case coverage and matches detections one to one by component pair, expansion status, and attributed files. It separately checks the normalized pair and file counts on each diagnostic, so duplicate observations do not add detections. The three labeled detections yield 3 true positives, 0 false positives, and 0 misses: precision is 3 / (3 + 0) = 1 and recall is 3 / (3 + 0) = 1. Across those detections there are 5 normalized head pairs. The deliberately incorrect component label yields 0 true positives, 1 false positive, and 1 miss (precision and recall 0). One incomplete-report case is unavailable and excluded from scoring.

This measures only the offline component-spread helper on the listed synthetic inputs. It does not measure jscpd execution, component ownership quality, external evaluation performance, CI behavior, a production quality floor, or live review outcomes. Floor selection remains an owner decision.
