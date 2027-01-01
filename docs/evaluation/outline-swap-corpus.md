# SpecTrace outline swap corpus v1

[`corpus.json`](../../fixtures/evaluation/outline-swap-corpus-v1/corpus.json)
contains five synthetic pairs of parsed Scenario Outline revisions for
[`analyzeGherkinExampleColumnSwaps`](../architecture/gherkin-example-column-swap.md).
The fixture records literal expected labels authored independently of the analyzer.

| Case                       | Expected behavior                                                                                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared-target-moved-rows` | Rail and road share an issue, names, line numbers and columns. Explicit mappings follow reversed rows across both files. Each swap belongs to its own project requirement. The unlisted issue stays out of the result. |
| `headers-follow-cells`     | Reordering headers with their cells preserves both bindings. The analyzer compares one block and emits no diagnostics.                                                                                                 |
| `duplicate-vectors`        | Three columns have equal value vectors. Moving destination ahead of origin and hub makes those two pairs ambiguous. Origin and hub retain their relative order.                                                        |
| `incomplete-beside-swap`   | Two blocks trade places. The missing coastal row prevents a swap claim for that block. The overseas swap remains attributable to its own rows and requirement.                                                         |
| `ragged-binding`           | A short van row blocks comparison even though the bike row exchanges values.                                                                                                                                           |

## Measured results

Four cases supply five comparable blocks, including the clean header reorder
and the valid sibling of the incomplete block. Precision divides matches by
observed diagnostics. Recall divides matches by expected labels.

| Scored diagnostic       | Matches | Extras | Misses | Precision | Recall |
| ----------------------- | ------: | -----: | -----: | --------: | -----: |
| `column_swap`           |       3 |      0 |      0 |      1.00 |   1.00 |
| `ambiguous_column_swap` |       2 |      0 |      0 |      1.00 |   1.00 |
| Both diagnostic types   |       5 |      0 |      0 |      1.00 |   1.00 |

The combined score measures correct classification and attribution. Only
three pairs have evidence of an exchange. Two blocks lack comparable evidence.
The suite matched one `incomplete_mapping` and one `binding_blocked` with
`ragged_row`, with zero extras or misses. Both are excluded from the table.

The suite requires the exact five unique case IDs. Each output can consume one
label in its case. All diagnostic fields except message text must match,
including code, scope, outline and block IDs, both revisions' locations, row
IDs and lines, placeholder pair, counts, evidence level and the full list of
affected requirements with kind, identifier and source. The suite also checks
the case summary, combined requirements, input immutability and stability under
reordering of outlines, targets and mappings.

Substituting the other outline's requirement list gives one miss and one extra
even though the issue is shared. Changing only the case, outline, block, rows
or column pair gives the same result. Duplicating one swap in place of the
other earns only one match.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/outline-swap-corpus.test.ts --maxWorkers=1
```

These offline results measure the helper on supplied inputs only. Evidence
remains `model_inferred`. The suite does not parse features, execute scenarios
or measure live SpecTrace quality. Production code, external datasets, CI gates
and quality floors remain unchanged.
