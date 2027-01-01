# i18next context coverage corpus v1

The versioned synthetic corpus in
`fixtures/evaluation/i18next-context-corpus-v1/corpus.json` exercises
`checkI18nextContextCoverage` through a Vitest replay. It has six cases: a missing
context despite a populated base key and a similarly named key in another namespace,
a corrected entry, a present opaque caller-resolved key containing periods, an
ambiguous mapping, an incomplete namespace, and a complete namespace with a missing
context. Each expected observation labels its exact diagnostic code, namespace, and
resource key. The replay separately checks `unknown-context-variant` for incomplete
data and `missing-context-variant` for a complete inventory.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/i18next-context-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The scorer matches exact labeled observations one to one. Unmatched actual
observations are false positives (extras); unmatched labels are misses. Across the
four labeled diagnostic observations, replay produced 4 true positives, 0 false
positives, and 0 misses: precision is 4 / (4 + 0) = 1.00 and recall is 4 / (4 + 0) =
1.00. The clean corrected and dotted-key cases contribute no expected diagnostic and
must produce no extras. An intentionally changed expected resource key is scored as
3 true positives, 1 false positive, and 1 miss, giving precision and recall of 0.75;
this verifies that the scorer detects both kinds of mismatch.

These scores describe only this small synthetic corpus and the deterministic helper.
They exclude real-world translation quality, i18next runtime behavior and fallback,
model or specialist performance, live reviews, production gates, companion
repositories, and statistical quality estimates. They set no official floor.
