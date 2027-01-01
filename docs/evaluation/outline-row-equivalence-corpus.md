# SpecTrace outline row equivalence corpus v1

The [seven synthetic cases](../../fixtures/evaluation/outline-row-equivalence-corpus-v1/corpus.json)
measure how well [`analyzeGherkinOutlineRowCollapse`](../architecture/gherkin-outline-row-collapse.md)
version `1.0.0` detects lost scenario diversity. A collapse requires distinct
inputs that produce the same ordered steps in one outline under the same
effective requirements. The fixture contains hand-written labels independent
of the checker output.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/outline-row-equivalence-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matched **5 of 5 groups** covering 12 row coordinates, with **0 false
positives and 0 misses**. Precision was **1.00** (5 matches / 5 reported) and
recall was **1.00** (5 matches / 5 labeled). The replay checks skipped outlines
separately. They contribute no matches to either metric.

## Expected groups

Each bracketed list gives the source row lines in one group.

| Case                                 | Expected result                                                                                                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unused-column-and-ragged-sibling`   | [10, 13, 14] and [12, 15]. Only the unused note varies within each group. The first group retains the duplicate at 14 and excludes the short row at 11.                       |
| `repeated-placeholder-across-blocks` | [10, 16, 17]. Both steps repeat a placeholder. Different splits of the same printed code survive column reordering. Restating the inherited issue leaves the scope unchanged. |
| `equal-steps-separate-scopes`        | [12, 13] and [19, 20]. Identical scans belong to different project requirements. Rows 14 and 21 each stand alone in their scope.                                              |
| `literal-duplicates`                 | No group. All header and value pairs agree even when the columns move.                                                                                                        |
| `step-boundaries`                    | No group. Joining steps with a newline would merge rows 9 and 10. Direct concatenation would merge 11 and 12.                                                                 |
| `step-order`                         | No group. Reversing the same two actions changes the sequence.                                                                                                                |
| `unsupported-argument`               | One `unsupported_step_argument` skip at outline line 4 for the doc string on step line 5.                                                                                     |

The scorer consumes each complete group label once. It compares the case ID,
path, outline line, scenario, effective requirement kinds and identifiers,
evidence level and every row coordinate, including Examples lines and names.
Substituting row 11 for 13 preserves the group size but costs one miss and one
extra. Changing only a requirement identifier has the same cost. Repeating a
reported group adds one false positive.

The test checks the entire serialized result for step templates, column names
and cell values, including unused cells and escaped newlines. Every expanded
step in this corpus contains a checked cell value. Only coordinates and trace
metadata appear in group labels.

These local scores cover normalized inputs and `model_inferred` evidence.
They establish neither Gherkin execution nor agent-wide performance. The
replay leaves the checker, `completetech-review-evals`, the per-agent quality
floor decision and regression policy unchanged.
