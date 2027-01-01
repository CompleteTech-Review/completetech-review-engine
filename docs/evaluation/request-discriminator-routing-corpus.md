# Request discriminator routing corpus v1

This local synthetic corpus evaluates `compareOpenApiRequestDiscriminatorTargets`
through its existing internal entry point against independently written expected
outputs for OpenAPI 3.1 JSON request bodies with explicit `oneOf` discriminator
mappings.

The six cases cover:

- `removed-explicit-mapping`: explicit removal of the `wallet` mapping on a
  retained `POST /payments` operation while keeping the schema in `oneOf`.
- `retargeted-explicit-mapping`: explicit retarget of `card` from `Card` to
  `CardV2` on a retained `POST /payments` operation.
- `simultaneous-same-tag-across-methods`: simultaneous retarget of `invoice` on
  `POST /events` and removal of `invoice` on `PUT /events`.
- `reordered-alternatives-only`: reordered `oneOf` alternatives and mapping keys
  with unchanged targets (clean).
- `added-discriminator-tags-and-operation`: newly added discriminator mapping
  tag and newly added `PUT /pets` operation (clean).
- `operation-display-changes-only`: changes to `info`, `operationId`, `tags`
  and `requestBody.description` with unchanged mapping targets (clean).

Each positive witness is keyed by case ID, diagnostic code, path, HTTP method,
discriminator property name, discriminator value, before target and after target
(or `null` for removals). Duplicate witnesses count once per expected match.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/request-discriminator-routing-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 4 true positives, 0 false positives, 0 misses,
precision 1.00 and recall 1.00. Duplicating an actual witness produced 4 true
positives, 1 false positive and 0 misses (precision 0.80, recall 1.00). Changing
one witness target in the negative control produced 3 true positives, 1 false
positive and 1 miss (precision 0.75, recall 0.75).

This measures only exact output from `compareOpenApiRequestDiscriminatorTargets`
on six small synthetic OpenAPI 3.1 JSON documents. It does not cover OpenAPI 3.0,
non-JSON media types, external or composed schemas, implicit discriminator
mappings, inconclusive-case recall, full pipeline replay, the companion
evaluation repository, or any owner-set quality floor or CI regression gate.
