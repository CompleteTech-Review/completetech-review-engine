# TestPilot test-footprint transpose corpus

The synthetic corpus in `fixtures/evaluation/test-footprint-transpose-corpus-v1/corpus.json`
checks whether `buildTestpilotTestFootprint` recovers each changed line and its
test identity from the line map. The hand-labelled matrix has two files, three
tests, overlapping coverage, and nine changed lines. `test-a` reports only
`alpha.ts`; the test distinguishes that absent file from reported but uncovered
and uninstrumented lines. Adjacent covered lines for one test are expected to
be merged in the returned footprint without combining different tests or files.

For each corpus case, the replay expands only the bounded changed spans and
compares covered, uncovered, and uninstrumented `(file, line, test)` cells
independently. Absent `(file, test)` pairs are checked separately. Every labelled
state has one-to-one matching: fixture precision is 1.00 and recall is 1.00.
The overlap case has eight covered test-line cells but six distinct covered
file-line cells. Reconstructing the union gives six, matching both the line map
summary and ensuring shared coverage counts once globally. A deliberately
removed expected cell and an added spurious cell each make exact-label scoring
fail.

The second case permutes report order and splits the changed spans into adjacent
ranges. Its complete footprint must equal the first case, which checks stable
ordering and range normalization while retaining the same independent labels.

Run the local replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/test-footprint-transpose-corpus.test.ts --maxWorkers=1
```

This measures only this hand-labelled synthetic fixture. It does not establish
production thresholds, evaluate external corpora, or change the analyzer.
