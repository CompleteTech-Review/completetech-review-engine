# ModelGuard array item endpoints corpus v1

The versioned synthetic cases in
`fixtures/evaluation/array-item-endpoint-corpus-v1/corpus.json` label complete
diagnostics independently from `compareModelArrayItemBounds`. Paths include the
reserved `$item` segment, and labels include bound direction plus before and
after endpoint values and exclusivity. Cases cover identical array leaf names
under separate objects (one tightens both bounds while the other relaxes), equal
endpoints becoming exclusive, a newly added limit, a corrected revision,
length-only changes, an unsupported tuple, and a contradictory interval. All
diagnostics retain `model_inferred` attribution.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/array-item-endpoint-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The suite requires the exact seven case IDs and matches complete observations to
independent labels one to one. The five supported diagnostics produce 5 true
positives, 0 extras, and 0 misses: local precision is 5 / 5 = 1 and local recall
is 5 / 5 = 1. A deliberately wrong sibling path produces one extra and one
miss (precision 1 / 2 = 0.5; recall 1 / 2 = 0.5). The corrected revision and
length-only change are clean cases. The unsupported tuple and contradictory
interval are each reported as unavailable evidence (`inconclusive`) and are
excluded from both score denominators.

These scores describe only this synthetic replay of the comparator's supported
subset. They do not measure model quality or real review outcomes and establish
no quality floor. External dataset results and any quality floor remain open
pending the evaluation owners' corpus and decision.
