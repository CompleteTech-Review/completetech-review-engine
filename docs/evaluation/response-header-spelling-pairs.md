# APIShield response header spelling pairs v1

The versioned synthetic corpus at
`fixtures/evaluation/response-header-spelling-pairs-v1/corpus.json` evaluates
`openapi-response-header-case-fold` pair attribution for response headers. Its
seeded comparison retains the old `X-Token`/`x-token` pair on `POST /orders`
status `201` and adds `X-TOKEN`. The two labels are the new pairs
`X-TOKEN`/`X-Token` and `X-TOKEN`/`x-token`, each identified by path, method,
status and normalized header. `X-Token` is reused on another status, another
method and another path; a lone spelling changes casing on `GET /orders` status
`200` without producing a finding. A repaired pair and an unresolved Header
Object reference cover clean and indeterminate outcomes.

Run the replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/response-header-spelling-pairs.test.ts --maxWorkers=1 --reporter=verbose
```

Labels in the fixture are authored independently from the comparator. Exact
diagnostics are matched one to one. Across complete comparisons the local
result is 2 true positives, 0 false positives and 0 misses: precision 1 and
recall 1. One unresolved case is counted separately as indeterminate. If one
new-pair label is replaced with the already-existing `X-Token`/`x-token` pair,
scoring gives 1 true positive, 1 false positive and 1 miss (precision 0.5,
recall 0.5). Reversing document key order leaves attribution unchanged.

These figures describe this small synthetic fixture and the comparator's
response-header spelling subset. They do not establish a production evaluation
floor or broad API compatibility result. External corpora and owner-approved
floors remain open.
