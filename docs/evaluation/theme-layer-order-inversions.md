# Theme layer order inversion replay v1

The internal `compareThemeLayerOrder` helper checks caller declared `above` and
`below` token pairs within named stacking contexts. It resolves exact-key aliases
inside each theme and reports a retained strict integer relation that becomes equal
or reversed. Each witness includes both normalized values and terminal token
locations. Pairs are scoped to their declared context and are not inferred from CSS.

Run the local replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/theme-layer-order-inversions.test.ts --maxWorkers=1 --reporter=verbose
```

The fixture has one independently labeled defect and one clean case. Replay matches
the exact witness: precision 1.00 and recall 1.00 (one true positive, zero false
positives, zero false negatives). Existing equal relations remain clean. Incomplete
inventories, absent references, cycles and noninteger or otherwise nonnumeric
declarations are unassessed and do not enter the score. The comparator bounds themes,
tokens, pairs, alias steps and output, and sorts results deterministically.

This is static_tool evidence from normalized local fixture data only. It does not
establish rendered geometry, screenshots, browser execution, source extraction or
production quality. Completeness is an input assertion. External evaluations,
release floors and runtime exports are unchanged.
