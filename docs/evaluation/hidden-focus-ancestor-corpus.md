# AccessFirst hidden focus ancestor corpus v1

The [static helper](../architecture/aria-hidden-focus-coverage.md) already tracked
hidden ancestors within a tree scope and reported uncertain focusability and
dynamic ancestry. This local replay tests what changes when a subtree moves.
Run it from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/hidden-focus-ancestor-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Paired trees

The [fixture](../../fixtures/evaluation/hidden-focus-ancestor-corpus-v1/corpus.json)
stores seven moves and independent base and head labels for every control.
The generator changes only the parent ID of the page's `actions` wrapper.
A separate walk follows parent IDs within each scope and checks every label
before Vitest calls `evaluateAriaHiddenFocusCoverage` in both node orders.

| Move                                                                | Expected head                                                                                                         |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Move the wrapper with `aria-hidden="false"` under the hidden drawer | The drawer still hides Save.                                                                                          |
| Move two buttons under the hidden panel inside the drawer           | Both cite the panel first, then the drawer. Save in the preview stays visible despite identical IDs and source range. |
| Return the wrapper from the panel to the toolbar                    | The base violation disappears.                                                                                        |
| Move from the toolbar to the root beside the drawer                 | Save stays visible.                                                                                                   |
| Move under the drawer with a different tool version                 | The violation remains unmapped, with no finding type or WCAG criteria.                                                |
| Move a control of uncertain focusability under the drawer           | The result remains inconclusive.                                                                                      |
| Move under a dynamic ancestor inside the drawer                     | Dynamic ancestry makes the result inconclusive.                                                                       |

## Local results

Only head violations enter the score. Each match consumes one label in the
same case and requires the exact scope, node, source range, nearest and ordered
hiding ancestors, rule, mapping, finding type, WCAG list and Tier 0 evidence.
The fixture maps `aria-hidden-focus` for tool version `1.0.0` to `aria` and
`4.1.2`. Version `1.0.1` tests the unmapped diagnostic.

Four exact matches (three mapped and one unmapped), zero extras and zero
misses give **precision 1.00 and recall 1.00**. Three clean controls emitted
no diagnostics. The two inconclusive controls were checked for exact reasons
and evidence and excluded from both denominators. In the two-button case,
omitting the inner panel from Save's label or swapping Save's scope with the
preview each leaves one match, one miss and one extra.

These results cover synthetic normalized inputs only. The provenance and
mapping are fixture data. This replay does not run a browser or linter, verify
accessibility compliance, update the external evaluation corpus, or set an
AccessFirst quality floor or release gate.
