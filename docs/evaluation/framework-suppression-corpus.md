# FrontendForge framework suppression corpus v1

The [offline corpus](../../fixtures/evaluation/framework-suppression-corpus-v1/corpus.json)
pairs synthetic baseline and head ESLint reports with changed ranges, tool
provenance, selected rules and separate suppression inventories. The
[Vitest suite](../../packages/evidence/test/framework-suppression-corpus.test.ts)
encodes each report as JSON bytes and calls
[`compareFrameworkLintSuppressions`](../architecture/framework-lint-suppression-delta.md).
Each case has an independently authored literal expectation.

## Scored cases

| Case                                   | Expected outcome                                                                                                                                                                                                                          |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `same-span-across-files`               | Five changed files share the name `List.tsx` and the rule `react/jsx-key` at lines 8–9. Cart and search gain suppressions, saved resolves, past keeps its suppression and live stays active. A second rule at the cart location resolves. |
| `preexisting-suppression`              | The suppression in past stays unchanged while the diagnostic in saved disappears without a suppression.                                                                                                                                   |
| `unrelated-rule-outside-changed-lines` | The unselected `no-console` messages and matching inventory rows at line 24 yield no labels.                                                                                                                                              |
| `selected-rule-outside-changed-lines`  | At line 24 the selected rule gains a bulk suppression in cart and stays active in search. Only lines 8–10 changed, so the label is `changed_file`. The caller-claimed baseline keeps the evidence level at `model_inferred`.              |

Across these four cases, newly suppressed diagnostics scored **3 true positives,
0 extras and 0 misses**. Precision was 3/3 = 1 and recall was 3/3 = 1.
The suite checks three resolutions and two unchanged suppressions separately.
Neither contributes a positive. A zero denominator yields an undefined metric
(`null`).

## Ambiguity and unavailable evidence

In `duplicate-head-rows`, two identical head rows for one disappearing diagnostic
produce one `duplicate_suppression_rows` match and no suppression or resolution.
The separate ambiguity score was 1 true positive, 0 extras and 0 misses
(precision 1, recall 1).

Five pairs were unavailable. A fatal error in saved prevents comparison even
when cart has a matching suppression. A changed rule set and a changed ESLint
version each prevent comparison. The two missing-evidence cases omit the head
inventory and the baseline report respectively. The suite checks each refusal
including its details. Ambiguities and refusals contribute neither predictions
nor labels to suppression precision or recall.

## Reproduction

The suite requires the exact set of unique IDs and their categories. Within
each case and output list it matches complete rows one to one, including path,
tool version, rule ID, inclusive span and all applicable classification fields.
It checks the input for mutation and repeats the replay with files, messages,
changed files and inventories reversed. Changing only the expected file from
cart to saved produces one miss and one extra (precision 0, recall 0) for that
row. Repeating a prediction consumes its label once and yields one extra.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/framework-suppression-corpus.test.ts --maxWorkers=1
```

These measurements cover the offline helper only. All provenance is synthetic.
The replay runs no ESLint plugins or models and verifies no live revisions.
For #809, the evaluation owners still need to add companion dataset cases and
run the agent harness. The owner must decide the quality floor in #413 before
CI maintainers can enforce it. This corpus changes no production code, external
dataset, quality floor or CI gate.
