# AccessFirst paired tab and focus corpus v1

This synthetic corpus projects a single normalized tab widget snapshot into the
`aria-tab-panel-pairing` and `aria-tab-stop-selection-fit` validators. The fixture
labels panel reciprocity independently from the selected tab's agreement with the
first sequentially focusable tab. It never treats those relationships as the
same outcome.

## Cases

| Case ID | Panel reciprocity | Selection and focus | Purpose |
| --- | --- | --- | --- |
| `reciprocal-and-selection-match` | reciprocal | matching | Clean positive control |
| `broken-reciprocity-and-selection-match` | broken | matching | Broken relationship with independent focus agreement |
| `reciprocal-and-selection-disagrees` | reciprocal | disagreement | Good relationship with independent focus disagreement |
| `broken-reciprocity-and-selection-disagrees` | broken | disagreement | Both relationships broken |
| `manual-activation-valid-links` | reciprocal | unknown: manual activation | Valid links remain determinate |
| `nested-lists` | reciprocal | matching | Nested list IDs are local to their own tablist/tree scope |
| `duplicate-local-ids-isolated-documents` | reciprocal | matching | Same IDs in separate documents remain independent |
| `unsettled-activation-preserves-relationships` | reciprocal | unknown: transient state | Focus uncertainty does not erase link evidence |

Source locations use `fixtures/evaluation/tab-pair-focus-corpus-v1/widget.html`.
The two projections use distinct caller-provided WCAG mapping versions, both
asserted by the replay. Exact emitted diagnostic objects, including codes and
source locations, are checked where either validator reports a finding.

## Scoring

The replay scores determinate panel statuses and determinate focus statuses
against the independent case labels. Unknown focus cases are reported separately
and excluded from precision and recall; they are never scored as matches. The
expected determinate totals are 20 panel relationships and 8 focus results. The
corpus is static normalized input: it does not execute keyboard interaction or
establish browser behavior or WCAG conformance.

## Local Vitest command

From the repository root with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/tab-pair-focus-corpus.test.ts --maxWorkers 1
```
