# APIShield server prefix coverage corpus v1

The seven comparisons in
`fixtures/evaluation/server-prefix-coverage-corpus-v1/corpus.json` use synthetic
decoded OpenAPI documents. Each status and diagnostic was hand-labeled before
replay through [`compareOpenApiServerPathPrefixes`](../architecture/openapi-server-path-prefix.md).

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/server-prefix-coverage-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What the exchange tests

Both revisions keep the same four prefixes at `https://api.example.com`.
A global comparison would miss both losses. GET inherits the document servers,
POST overrides them, and both keep `/shared`.

| Retained operation | Lost                | Added               |
| ------------------ | ------------------- | ------------------- |
| GET /orders        | `/archive`, `/read` | `/write`            |
| POST /orders       | `/write`            | `/archive`, `/read` |

A second seed removes the root prefix from the path default for `GET /stock`.
It retains `/v2` and adds nothing. The POST override keeps `/`. The corrected
exchange and two independent clean cases cover reordered lists, equivalent
empty and slash root paths, duplicate entries and a purely additive override.

A relative URL and a templated server each require a single `inconclusive`
diagnostic. The template on POST suppresses even the apparent GET loss in
that comparison. Both cases are checked separately and excluded from scoring.

## Local results and limits

Within each complete case, an observation consumes one matching label. The
entire diagnostic must agree, including code, path, method, both sorted prefix
arrays and evidence level. Across five complete cases the replay matched
3 losses with 0 extras and 0 misses. Precision (matches over observations)
and recall (matches over labels) were both 1.

On the exchange alone, swapping just the methods, just the lost prefixes or
just the added prefixes produced 0 matches, 2 extras and 2 misses each time.
Precision and recall both fell to 0. Repeating one observation in place of
the other gave one match, one extra and one miss.

This offline replay makes no network requests. It measures only the helper's
supported subset on these inputs. Live routing, API compatibility and agent
quality remain unverified. The companion corpus, owner-set quality floor and
manifest or prompt regression policy are outside this evaluation.
