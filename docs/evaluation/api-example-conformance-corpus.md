# APIShield offline API example conformance corpus v1

The seven synthetic OpenAPI 3.0.3 revision pairs in
`fixtures/evaluation/api-example-conformance-corpus-v1/corpus.json` independently
evaluate `compareOpenApiResponseExampleFit` from `@ctr/evidence`
(`packages/evidence/src/openapi-response-example-fit.ts`). Expected labels are
authored directly in the fixture and matched one to one by code, path, method,
status, media type, example name, property and evidence level.

## Cases

| Case ID                                  | Category            | Expected status | Expected diagnostics                                                           |
| ---------------------------------------- | ------------------- | --------------- | ------------------------------------------------------------------------------ |
| `stale-example-after-enum-contraction`   | defect              | `complete`      | 1 (`legacy`/`status`)                                                          |
| `edited-example-outside-unchanged-enum`  | defect              | `complete`      | 1 (`active`/`plan`)                                                            |
| `repaired-example-with-enum-contraction` | clean               | `complete`      | 0                                                                              |
| `identical-property-in-distinct-scopes`  | defect              | `complete`      | 1 (`200` `application/json` `sample`/`state`; `201` and `text/plain` excluded) |
| `valid-zero-and-false-values`            | clean               | `complete`      | 0 (`0` and `false` preserved with type-sensitive matching)                     |
| `external-example-unresolved`            | external-unresolved | `complete`      | 0 (helper skips `externalValue` without resolving it)                          |
| `unsupported-schema-ref`                 | inconclusive        | `inconclusive`  | 1 (`{ code: 'inconclusive' }`)                                                 |

## Focused test command

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/api-example-conformance-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## Local results

Across the five verified complete comparisons (three defect cases and two clean
cases), the suite measures:

- True positives: `3`
- False positives: `0`
- False negatives: `0`
- Precision: `1`
- Recall: `1`

Separately counted and excluded from precision/recall:

- `external-unresolved` cases: `1` (`external-example-unresolved`, where the helper
  returns `status: 'complete'` and `diagnostics: []` because it skips
  `externalValue` entries rather than fetching or resolving them)
- `inconclusive` cases: `1` (`unsupported-schema-ref`, where the helper returns
  `status: 'inconclusive'` and `diagnostics: [{ code: 'inconclusive' }]`)

Every case asserts that sample values, enum values, summaries, descriptions,
external URLs and `$ref` targets listed in `forbiddenSubstrings` never appear in
the serialized result. Negative tests confirm that changing either `exampleName`
or `status` in an expected label fails one-to-one grading with one false positive
and one false negative.

## Scope and limits

These numbers describe only seven synthetic offline inputs to the helper's
documented subset. They are not model or specialist quality estimates,
production evaluation floors, or CI regression gates. They do not validate
external examples, resolve `$ref` or composition schemas, or establish
provenance. Production code, external evals, quality floors and CI gates remain
untouched.
