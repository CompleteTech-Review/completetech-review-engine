# APIShield request array default uniqueness corpus v1

The [seven synthetic cases](../../fixtures/evaluation/array-default-uniqueness-corpus-v1/corpus.json)
store paired request property maps, the operation, expected status and hand-written
diagnostics. The replay wraps each map in an inline OpenAPI 3.1
`application/json` request body and calls `compareOpenApiRequestArrayUniqueDefaults`.

For each supported case, an independent check matches properties by name and
requires `uniqueItems` to change from omitted or false to true. The default must
keep the same length, order, types and values. The check enumerates every pair
of indices `i < j` using strict equality. Three equal pairs in `weights` count as
one conflict. The repeated zero in `priorities` counts separately.

On `PATCH /preferences`, both boolean arrays gain the constraint and the
properties switch order. Only `flags` repeats a value. Moving its label to
`fallbackFlags` produces one miss and one extra. Matching consumes each label
once within its case and checks the entire diagnostic, including code, path,
method, property and `static_tool` evidence level.

## Local replay

From the repository root with Node 24 and dependencies installed, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/array-default-uniqueness-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Six complete comparisons yielded 3 true positives, 0 extras and 0 misses.
Precision was 3 / (3 + 0) = 1 and recall was 3 / (3 + 0) = 1. Four controls
expect no new conflict. They cover a corrected default, an already active
constraint, distinct primitives such as `1` and `"1"`, and a reordered default
that still contains duplicates. The unsupported item reference yielded one
`inconclusive` diagnostic, checked separately and excluded from both denominators.

These results describe only the [offline helper](../architecture/openapi-request-array-unique-default.md)
on these fixtures. Runtime API behavior and specialist performance remain
unmeasured. External corpus replay, an owner-approved quality floor and a
regression gate remain open under #512.
