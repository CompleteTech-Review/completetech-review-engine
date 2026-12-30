# JourneyWise analytics event baseline corpus v1

`packages/evidence/test/fixtures/evaluation/journey-wise-baseline-v1/corpus.json` contains four fictional
before/after declaration pairs. The seeded checkout case adds required properties;
the signup case changes a declared property type. A stable same-named property on a
separate event checks event-scoped identity. The unchanged control includes reordered
properties and an optional addition, and the corrected checkout follow-up keeps its
new property optional. Expected labels are authored directly from these contracts,
independently of comparator output.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-wise-baseline-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay calls `compareAnalyticsEventSchemas` and matches each observation one to
one by case, event, diagnostic code, and exact change identity (property and, for a
type change, both declared types). Unrelated events cannot contribute a match. The
three labeled schema observations yield 3 true positives, 0 false positives, and 0
misses: precision is 3/(3+0) = 1 and recall is 3/(3+0) = 1. Both clean cases yield
no observations. The test changes one expected event label and verifies that the
result becomes 1 true positive, 1 false positive, and 1 miss (precision and recall
1/2).

These observations describe declared schema differences only. They do not establish
whether a consumer actually breaks, whether events are emitted, or how users behave.
This small synthetic replay measures only the offline comparator on complete,
normalized declarations. It does not measure extraction, the JourneyWise agent,
real-world quality, a per-agent floor, or a CI regression gate; those remain open.
