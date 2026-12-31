# Multipart part corpus v1

`fixtures/evaluation/multipart-part-corpus-v1/corpus.json` is a synthetic
offline defect and clean PR corpus for `compareOpenApiMultipartEncoding`
(`openapi-multipart-encoding`). Its hand-authored labels identify each expected
removed concrete media type by `method`, `path`, `part`, and `mediaType`. The
replay runs strictly offline against decoded OpenAPI documents and does not
contact external services or invoke a model.

The five cases cover:

- **Shared part names narrowed on one operation** (`defect`): both `POST /uploads`
  and `PUT /uploads` declare `photo` and `archive` with different encodings.
  `POST /uploads` removes `image/jpeg` from `photo` and `application/gzip` from
  `archive`, while sibling `PUT /uploads` retains both concrete media types.
- **Corrected head** (`clean`): restores both removed concrete media types on
  `POST /uploads` so the diff reports no removed choices.
- **Reordered and extended allowed sets** (`clean`): reorders media type lists
  with mixed casing and adds new concrete media types on both operations without
  removing any baseline choice.
- **Removed operation** (`clean`): deletes `DELETE /uploads` while keeping
  `POST /uploads` unchanged; removed operations fall outside the analyzer's
  retained-operation comparison boundary.
- **Referenced schema** (`inconclusive`): introduces a `$ref` under
  `multipart/form-data.schema` alongside a narrowed `photo` media type. The
  analyzer returns `status: "inconclusive"` with `[{ code: "inconclusive" }]`,
  and the scorer counts the case as unavailable rather than as a clean or defect
  result.

The Vitest replay matches removed choices one to one by `(method, path, part,
mediaType)`. On the independent labels, the four available cases produce local
precision **1.00** (2 true positives, 0 false positives) and recall **1.00**
(2 true positives, 0 misses), with 1 unavailable case due to the referenced
schema. Relocating the expected `photo` / `image/jpeg` removal from `post` to
the sibling `put` produces 1 true positive, 1 false positive, and 1 miss,
changing both precision and recall to **0.50**.

These are local synthetic fixture metrics, not external benchmark results or a
release quality floor. No owner quality target or release gate is configured
here.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/multipart-part-corpus.test.ts --maxWorkers=1
```

Existing comparator unit coverage remains in
`packages/evidence/test/openapi-multipart-encoding.test.ts`.
