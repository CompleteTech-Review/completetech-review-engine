# VisualGuard Stylelint changed-range corpus v1

This synthetic offline corpus exercises `mapStylelintChangeEvidence` with
independently authored Stylelint warnings and expected labels. It covers
overlapping changed CSS ranges (including a warning whose start line precedes
the changed interval and whose inclusive end overlaps it), a warning outside
changed lines in a changed file, an inventoried unchanged file, exact duplicate
observations, two distinct rules sharing the same location, a corrected clean
stylesheet, a report from a file outside the reviewed inventory, incomplete
report and inventory states, and a failed parse. No Stylelint process runs.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/stylelint-range-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires the exact stable case ID set and matches emitted diagnostics
one to one by path, line and column range, rule ID, and change classification.
The overlapping-range case also checks that classifying only the start line
(`src/styles/card.css:6`) yields `changed_file`, while the full `[6, 8]` range
overlaps changed lines `[8, 10]` and yields `changed_line`. All diagnostics are
checked for `evidenceLevel: 'static_tool'` and `tier: 0`.

Across the three scoreable defect cases (`overlapping-changed-ranges`,
`exact-duplicate-observations`, and `distinct-rules-same-position`), the 7
labeled diagnostics produced 7 true positives, 0 false positives, and 0 false
negatives: precision is 7/7 = 1 and recall is 7/7 = 1 (5 `changed_line`, 1
`changed_file`, and 1 `unchanged_file`). The remaining states are checked
independently of the defect score:

- `corrected-clean-stylesheet`: `status: 'complete'` with 0 diagnostics, so
  precision and recall denominators are both zero (`null`).
- `unreviewed-inventory-file`: `status: 'complete'` with 1 `unreviewed_file`
  diagnostic (1/1 precision and recall).
- `incomplete-report` and `incomplete-inventory`: `status: 'incomplete'` with
  diagnostics cleared so neither is mistaken for a clean run.
- `parse-failure-report`: `status: 'parse_failure'` with diagnostics cleared.

Reversing `inventory.files`, `changedFiles`, each file's `lines`, and
`report.warnings` produces identical mapped diagnostics and identical scores for
every case. Duplicate observations cannot reuse an expected label, and a changed
rule label produces 1 false positive and 1 false negative (precision 0, recall
0).

These results measure only this small synthetic corpus and the existing
`mapStylelintChangeEvidence` helper. They do not measure Stylelint execution,
design-token checks, review quality, the full VisualGuard agent, or live
repositories. Production code, external datasets, quality floors, and CI
release thresholds remain unchanged and open.
