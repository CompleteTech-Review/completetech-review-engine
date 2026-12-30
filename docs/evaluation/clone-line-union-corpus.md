# CleanCode clone changed-line union corpus v1

This fictional offline corpus evaluates `correlateCloneBlocks` together with
`summarizeCloneChangedLineCoverage`. Labels in the test are independently written
from the fixture inputs. The corpus includes several clone counterparts covering
the same changed range, a disjoint hunk whose only covered line is the inclusive
block endpoint, reversed pair sides, untouched clones, and a valid empty result.
Every complete case labels the sorted `(path, changedLines)` tuples and exact total;
zero-coverage changed files remain explicit tuples. Missing pair or changed-line
evidence is reported as unavailable and is not scored as a clean result.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-line-union-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact six-case inventory. It matches each path/count tuple
one to one; an observed duplicate cannot consume a second label. It checks each
case total separately and verifies the aggregate count of labeled tuples. The four
complete cases contain 9 expected tuples: 9 true positives, 0 false positives and
0 false negatives. Local tuple precision is 9/(9+0) = 9/9 = 1, with denominator 9
observed tuples; local tuple recall is 9/(9+0) = 9/9 = 1, with denominator 9
expected tuples. The two incomplete-evidence cases have no precision or recall
denominator and make no cleanliness claim. The four complete case totals sum to
14 covered changed lines.

These measurements describe only this small synthetic corpus and the existing
offline helpers. They do not measure jscpd execution, report completeness, the full
CleanCode agent, or live repositories. The requested external evaluation harness,
per-agent quality floor and regression gate are not present in this scoped task and
remain open for the evaluation and CleanCode owners; no quality target is inferred.
