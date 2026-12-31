# DocSmith footnote recursion corpus v1

The [local corpus](../../fixtures/evaluation/footnote-recursion-corpus-v1/corpus.json)
pairs complete base and head snapshots of caller-extracted Markdown footnotes.
Run the replay from the repository root with Node 24.

```bash
pnpm --filter @ctr/evidence exec vitest run test/footnote-recursion-corpus.test.ts --maxWorkers=1
```

## What counts as a finding

[`compareMarkdownFootnoteCycles`](../architecture/markdown-footnote-cycles.md)
reports a cycle newly reachable from a particular body occurrence. The test
matches each hand-written diagnostic once by case ID, code, body occurrence ID,
document path, head line and ordered witness. Each witness step records the
target label and the line of the reference inside the definition.

| Case                                   | Expected head diagnostics                                                                                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `body-reaches-dormant-cycle`           | A new body reference on line 7 reaches the existing self-reference on line 22.                                                                                                   |
| `indirect-cycle-under-valid-reference` | The reference on line 3 now reaches a loop from build to install and back. The witness uses lines 21 and 31, excluding the approach from setup and the later mention on line 24. |
| `two-roots-one-loop`                   | The same cost and rate loop produces separate findings on lines 4 and 16.                                                                                                        |
| `unused-recursion`                     | None. The body never cites the recursive draft note.                                                                                                                             |
| `shared-acyclic-tail`                  | None. The platform branches converge at cache and end at storage.                                                                                                                |
| `identical-labels-separate-documents`  | None. The opposite links belong to different documents.                                                                                                                          |
| `pre-existing-cycle-moved`             | None. Moving the body and definition preserves the existing cycle for that occurrence.                                                                                           |

## Local results

All nine tests passed with checker version `1.0.0`. Reversing the uses and
definitions in both snapshots preserved every diagnostic and witness. Only the
original replay counts toward the totals.

| Expected labels         | True positives | False positives | False negatives | Precision | Recall |
| ----------------------- | -------------: | --------------: | --------------: | --------: | -----: |
| Hand-labeled corpus     |              4 |               0 |               0 |      1.00 |   1.00 |
| One wrong witness label |              3 |               1 |               1 |      0.75 |   0.75 |
| One wrong witness line  |              3 |               1 |               1 |      0.75 |   0.75 |

These measurements cover seven synthetic cases. They assume accurate extraction
and stable occurrence IDs. They do not measure Markdown rendering, live DocSmith
performance or the external evaluation corpus. No agent floor, threshold or
regression policy changes.
