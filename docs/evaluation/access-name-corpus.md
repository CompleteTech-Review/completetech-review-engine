# AccessFirst accessible button name corpus v1

This synthetic corpus exercises `evaluateAriaAccessibleNameCoverage` with
normalized observations from the supported axe-core 4.10.3 checker identity and
explicit inclusive head-side changed-line ranges. The independently authored
labels cover a missing button name at the changed range boundary, a corrected
button, a missing name outside the changed lines, an indeterminate name, an
exact-rule mapping mismatch and unavailable execution provenance.

The evidence package test requires the exact six case IDs and compares each
complete diagnostic and the uncertainty and unchanged counts. Confirmed mapped
observations are matched one to one by exact rule, repository path and line and
column location. Mapping output and Tier 0 `static_tool` evidence are checked
separately. The synthetic scored set has 1 true positive, 0 false positives and
0 misses: precision 1.00 and recall 1.00. A deliberately changed location label
produces 0 true positives, 1 false positive and 1 miss: precision 0 and recall 0. The unmapped case and the unavailable-provenance case are counted separately
from confirmed mapped precision and recall.

Run the focused corpus test from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/access-name-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This is an offline synthetic evaluation of normalized checker observations and
caller-supplied mapping and change ranges. It does not run a browser or checker,
authenticate provenance, inspect application markup, or certify accessibility.
Companion data, quality floors and CI policy remain unchanged and open for their
respective maintainers and owner decisions.
