# APIShield query serialization corpus v1

`fixtures/evaluation/query-serialization-corpus-v1/corpus.json` is a versioned,
synthetic replay set for `compareOpenApiParameterSerialization`. It exercises
implicit query array defaults against explicit equivalents, a style-only change,
an explode-only change, a combined style and explode change, repeated parameter
names on different methods and paths, a removed operation, and an unsupported
reference that makes the comparison inconclusive.

The changed cases label the exact operation and query parameter identity and the
effective `{ style, explode }` settings on both sides. The paired clean case
covers equivalent implicit and explicit defaults. Descriptions and response
examples appear in the input documents to verify that they never enter projected
diagnostics. A recursive key permutation replay verifies deterministic output
order independent of object insertion order.

The test matches labels one to one by their complete diagnostic value, then
scores precision and recall over complete comparisons. The local corpus result
is 4 true positives, 0 extras and 0 misses: precision 1.0 and recall 1.0. One
unsupported-reference case is counted separately as inconclusive and does not
contribute to those scores. A deliberately incorrect operation label produces
zero true positives, four extras and one miss, confirming that the scorer
requires exact identities.

Replay from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/query-serialization-corpus.test.ts
```

These results describe only this synthetic corpus and local comparator replay.
They do not set an external corpus, a quality threshold, or a release gate.
