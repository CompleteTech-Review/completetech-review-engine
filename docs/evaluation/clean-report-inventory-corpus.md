# CleanCode report inventory corpus v1

`clean-report-inventory-corpus.test.ts` replays hand-labeled local SARIF bytes
through `checkCleanCodeReportCoverage` using a trusted synthetic inventory. The
cases combine expected tool versions, a replayed artifact, missing coverage, an
unexpected artifact, and a stale head beside an independent valid report. A
separate delivery with the wrong tool version is rejected as mismatched. A
repaired delivery set restores full coverage, and a valid empty SonarQube report
demonstrates complete delivery with zero observations.

Coverage completeness, admitted and expected counts, issue codes, and missing
artifact IDs are asserted separately. Admitted tool and rule pairs are matched
one to one independently of delivery order. The four labeled observations yield
4 true positives, 0 false positives, and 0 false negatives: precision is 4/4 = 1
and recall is 4/4 = 1. Changing a repaired case's Clippy rule label yields 2 true
positives, 1 false positive, and 1 false negative (precision and recall 2/3).
The zero-result case contributes no observation to either denominator.

Focused command from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clean-report-inventory-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

These counts measure only the small synthetic coverage corpus and the existing
admission/import helper. They do not measure tool execution, CleanCode review
quality, production inventory authority, or live CI delivery. No external
dataset or quality floor is changed.
