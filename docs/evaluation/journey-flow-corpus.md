# JourneyWise journey flow corpus v1

`fixtures/evaluation/journey-flow-corpus-v1/corpus.json` contains seven fictional
before/after flow graph pairs. The complete cases cover a removed action, a removed
destination alternative, a redirected action, a harmless addition, a repaired graph,
and parallel flows that reuse state and action names. A partial head is recorded as
unavailable for loss evaluation and must produce the comparator's inconclusive result.
Expected labels are authored from the fictional graph changes independently of the
comparator output.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-flow-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay calls `compareJourneyTransitionLoss` and matches observations one to one
within each case by diagnostic kind, full flow identity, source, action, and destination
identity. Redirect labels include both the old and new destination. A reversed inventory
of each complete case must produce identical diagnostics. Changing a labeled flow and
destination demonstrates that a wrong label contributes one false positive and one
miss. The four complete seeded observations yield 4 true positives, 0 false positives,
and 0 misses: precision is 4/(4+0) = 1 and recall is 4/(4+0) = 1. The two complete
control cases yield no observations. One partial case is reported separately as
unavailable; it does not enter precision or recall.

All comparator evidence remains `model_inferred`. This synthetic replay measures only
the offline comparator on caller-normalized flow graphs. It does not measure extraction,
the JourneyWise agent, real-world quality, a per-agent floor, or a CI regression gate;
those remain open.
