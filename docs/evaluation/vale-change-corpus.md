# DocSmith Vale change corpus v1

The synthetic, hand-labeled cases in
`fixtures/evaluation/vale-change-corpus-v1/corpus.json` replay
`projectValeProseEvidence` on normalized observations and file coverage. The
corpus contains invented rule IDs and repository-relative paths, no customer
prose, and no Vale execution. Labels were assigned from the case scenarios
before replay.

The cases cover the same observation on an unchanged line and then on a changed
line, identical observation identities in two files with only one file changed,
adjacent changed ranges, three severities, and a reviewed file with no
observations. Complete empty coverage is labeled `clean`; empty results with a
skipped or failed file are labeled `incomplete`. Observation labels include
path, line, rule identifier, severity, and changed-line classification. File
status and run status/evidence level are asserted separately.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/vale-change-corpus.test.ts --maxWorkers=1
```

On corpus v1 the one-to-one observation replay measured 7 true positives, 0
false positives, and 0 misses: precision `7/7` (1) and recall `7/7` (1). The
drift check changes one expected changed-line label and measures 0 true
positives, 1 false positive, and 1 miss for that case (precision 0, recall 0);
the test asserts that such drift fails. Empty observation cases have zero
observation denominators and are evaluated through their independent coverage
labels.

This is a focused offline projection evaluation. It does not run Vale, verify
execution provenance, evaluate DocSmith or GitHub pull requests, draw on an
external dataset, establish a quality floor, or add a regression gate. Live
integration and any quality-floor decision remain open for the relevant owners.
