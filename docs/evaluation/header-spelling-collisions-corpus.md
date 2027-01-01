# APIShield request header spelling collisions v1

The five fictional comparisons in
`fixtures/evaluation/header-spelling-collisions-corpus-v1/corpus.json` replay
`compareOpenApiRequestHeaderCaseCollisions` offline. On `/beds`, GET overrides
`X-Row` and POST overrides `X-Plot`. Adding `x-plot` to GET collides with the
inherited `X-Plot`. POST already has that pair. Removing just the GET spelling
repairs the new collision and leaves the query parameter intact.

On `/harvests`, GET and POST introduce different pairs for the same normalized
name. The clean `/trays` case combines an exact header override with a same-named
query parameter. An unsupported POST reference in a separate comparison makes
the whole result inconclusive, suppressing an otherwise visible GET collision.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/header-spelling-collisions-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches each full diagnostic to one independent label within its
case, including path, method, normalized name, exact spellings and origins.
Changing only the expected GET method to POST on `/harvests` yields one match,
one extra and one miss. A change to one spelling has the same effect.

The four complete comparisons yielded **3 true positives, 0 extras and 0
misses** for **precision 1.0 and recall 1.0**. The one inconclusive comparison
is unscored. These figures cover only the comparator's
[supported subset](../architecture/openapi-request-header-case-collision.md)
on these inputs. The external corpus, per-agent floor and release gates remain
outside this local evaluation.
