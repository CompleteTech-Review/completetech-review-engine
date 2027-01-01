# CleanCode Radon span corpus v1

`radon-span-corpus-v1` is a synthetic offline evaluation of the existing
`projectRadonComplexity` helper using caller-decoded reports attributed to pinned
Radon 6.0.1. Its mixed case has same-named functions in separate files, a changed
line inside a long function span, an unchanged high score, a score exactly at the
threshold, and a score above it. A paired corrected head reduces a function from
above the threshold to below it. Separate outcomes cover a parse failure and a
successfully measured file with no findings.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/radon-span-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact stable case ID set and matches labels one to one by
path, function name, start and end coordinates, complexity score, supplied
threshold, and change classification. All 3 labeled violations match: 3 true
positives, 0 false positives, 0 false negatives, precision 3/3 = 1, and recall
3/3 = 1. The labels cover one `changed_line`, one `changed_file`, and one
`unchanged_file` finding. A deliberately altered score produces one miss and the
three actual observations as extras. The score equal to threshold does not
violate; the corrected head is also below threshold and has no violations.

Parse failures are returned separately from measured files. The parsing-error
and empty-measurement case has no scoreable findings, so it makes no precision,
recall, or cleanliness claim. These results measure only this small synthetic
fixture and the existing projection helper. They do not measure Radon execution,
source parsing, extraction completeness, live repositories, or CleanCode review
quality. Production behavior, external datasets, and release thresholds are
unchanged.
