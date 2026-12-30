# CleanCode Ruff changed-range corpus v1

This fictional offline corpus exercises `normalizeRuffChangeEvidence` with
independently authored SARIF 2.1.0 inputs and labels. It covers a diagnostic whose
start line precedes a changed interval but whose inclusive end overlaps it, two
disjoint changed intervals in one file, a changed-file diagnostic outside both
intervals, an unchanged file, an empty valid report, an unmapped result, and a
wrong SARIF tool identity. No Ruff process runs.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/ruff-range-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact case ID set and matches observations one to one by
rule ID, path, start and end coordinates, change classification, and inclusive
overlap. The preceding-start case separately checks that classifying only its
start line yields `changed_file`, while the complete `[8, 10]` diagnostic range
overlaps changed line 10 and yields `changed_line`. Duplicate observations cannot
reuse a label, and a deliberately altered rule label produces a false positive and
a miss.

The four available labeled observations produced 4 true positives, 0 false
positives, and 0 false negatives: precision is 4/4 = 1 and recall is 4/4 = 1.
Classification coverage is 2 changed-line observations, 1 changed-file
observation, and 1 unchanged-file observation. The empty valid report has no
observations and therefore has unavailable precision and recall (both denominators
are zero); it makes no cleanliness claim. Two cases are unavailable for scoring:
the missing physical location is rejected by `normalizeSarif` before mapping, and
the wrong driver identity is rejected against trusted Ruff provenance. Thus the
normalizer's `unmapped` count cannot be exercised by a valid normalized SARIF
result.

These results measure only this small synthetic corpus and the existing
normalization helper. They do not measure Ruff execution, extraction, review
quality, the full CleanCode agent, or live repositories. The companion evaluation
data, quality floor, and CI regression policy remain untouched and open.
