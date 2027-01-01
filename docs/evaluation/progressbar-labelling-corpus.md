# AccessFirst progressbar labelling corpus v1

The [seven hand-labelled cases](../../fixtures/evaluation/progressbar-labelling-corpus-v1/corpus.json)
compare normalized snapshots of a synthetic multi-step upload form. The existing
[`evaluateAriaProgressbarNameLoss` comparator](../architecture/aria-progressbar-name-loss.md)
already distinguishes a missing name from a missing label target. This replay
checks its Tier 0 findings against independent labels for each control.

- The file transfer keeps `value: 64` and `valueText: "64% uploaded"` when its
  only `aria-labelledby` target disappears. A second version keeps a valid
  `aria-label` and retains its name.
- The indeterminate safety scan loses its only `aria-label`. The same change
  on a hidden scan produces no finding.
- A native `<progress>` loses its label while saving the file. Two other native
  controls lack a resolved role or naming evidence.
- The form and an attachment frame reuse the same transfer ID and source
  locations. Only the frame loses its label.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/progressbar-labelling-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

All 11 tests passed. The scorer matches each `missing_name` or `missing_target`
finding once within its case. It compares the complete label, including document,
element, both source locations, name statuses, reason, target IDs, label count,
indeterminate flag, rule and evidence.

| Replay                           | True positives | Extras | Misses | Precision | Recall |
| -------------------------------- | -------------: | -----: | -----: | --------: | -----: |
| Hand-labelled losses             |              4 |      0 |      0 |      1.00 |   1.00 |
| Frame label assigned to the form |              3 |      1 |      1 |      0.75 |   0.75 |

Two controls retained their names and one became hidden. The test separately
matched two `unresolved_input` findings, one for a partially resolved target list
and one for an incomplete snapshot. The two native evidence gaps and an
indeterminate name status accounted for three inconclusive observations. Neither
kind of uncertainty counts as a verified loss or a clean result.

These measurements cover only the supplied static observations. They establish
no browser or assistive technology behavior, accessibility conformance, external
evaluation result, AccessFirst quality floor or release gate.
