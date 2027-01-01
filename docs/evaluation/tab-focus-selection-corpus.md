# AccessFirst tab focus and selection corpus v1

[Seven synthetic snapshots](../../fixtures/evaluation/tab-focus-selection-corpus-v1/corpus.json)
exercise [`inspectAriaTabStopSelectionFit`](../architecture/aria-tab-stop-selection-fit.md)
offline. The inspector already compared settled automatic selection with the first
enabled, focusable tab in sequential order. The corpus adds independently written
result and observation labels for each snapshot.

In `reused-ids-across-documents`, the editor and preview render the same component
with the same local tablist IDs, tab IDs and source locations. Each list selects
`summary`. Focus order puts `detail` first only in the editor's `main` list and
the preview's `sidebar` list. The other two lists match. In
`disabled-before-disagreement` and `disabled-before-match`, the disabled first
tab has no order and must be ignored.

## Local results

The three scored cases contain three disagreements and three matching lists.
All three disagreements matched one to one, with **0 extras, 0 misses, precision
1.00 and recall 1.00**. Matching lists emitted no observations. Precision divides
matches by emitted observations and recall divides matches by expected observations.

Four cases returned `unknown` with no observation. Each is counted separately
and excluded from both denominators.

| Case                    | Reason                   |
| ----------------------- | ------------------------ |
| `disabled-selection`    | `unresolved_state`       |
| `manual-activation`     | `manual_activation`      |
| `missing-focus-order`   | `missing_focus_evidence` |
| `incomplete-membership` | `incomplete_membership`  |

The suite requires the exact set of unique case IDs and compares every tablist
result. Within each case it matches observations by document, tablist, disagreement
code, selected and focused tab IDs, both source locations, ordered WCAG criteria
and Tier 0 static evidence. It checks the caller's mapping version and criteria,
input immutability and stability under document, list and tab reordering.

Moving one expected disagreement to the other document produced one miss and
one extra. Exchanging both document labels preserved the observation count but
produced two misses and two extras in that case (precision 0, recall 0).
Duplicating one observation in place of the other also cost one match.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/tab-focus-selection-corpus.test.ts --maxWorkers=1
```

These measurements cover only caller-normalized static evidence. They do not
verify mapping authority, browser behavior, WCAG compliance or live agent quality.
Production code, external datasets, CI gates and quality floors are unchanged.
