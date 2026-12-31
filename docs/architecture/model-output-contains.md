# Offline ModelGuard output contains constraint delta

`compareModelOutputContains` is an internal offline comparison for array
`contains`, `minContains`, and `maxContains` constraints on a narrow subset of
decoded ModelGuard output schemas.

## Supported input subset

Both inputs must be plain JSON object schemas declaring the same supported
`$schema` dialect:

- `https://json-schema.org/draft/2020-12/schema`
- `https://json-schema.org/draft/2019-09/schema`

Object nodes may declare `type: "object"`, `properties`, and optional
`required`. Array nodes may declare `type: "array"`, optional nested `items`,
optional `minItems` / `maxItems`, optional `contains`, and optional
`minContains` / `maxContains`. Primitive nodes declare `type` as one of
`string`, `number`, `integer`, `boolean`, or `null`.

The `contains` subschema must be an inline primitive constraint with only
`type` and an optional matching `const`. Limit keywords must be safe
nonnegative integers. When `contains` is present, `minContains` defaults to
`1`, and an effective minimum greater than `maxContains` (including an
explicit `maxContains: 0` without `minContains: 0`) is treated as an impossible
interval and returns `inconclusive`. When `contains` is absent, `minContains`
and `maxContains` are ignored as metadata under the supported dialects.

References, compositions (`allOf`, `anyOf`, `oneOf`, `not`), extra keywords,
incompatible or unsupported dialects, shape mismatches, and changed `contains`
predicates on matched array paths return `inconclusive`.

## Diagnostics

The helper traverses matched nested object and array paths (array item steps
appear as `[]`) and emits deterministic `model_inferred` diagnostics sorted by
path and code:

- `removed-contains` when `contains` is dropped from a path whose previous
  effective minimum was greater than `0` or that had an explicit `maxContains`
- `decreased-min-contains` when the effective minimum drops on an unchanged
  `contains` predicate
- `increased-max-contains` when the effective maximum widens on an unchanged
  `contains` predicate

Tightened constraints, unchanged constraints, newly added `contains`, and
unmatched properties do not emit diagnostics.

## Bounds and evidence limits

The decoded graph uses the same bounds as `model-array-schema-delta`: 20,000
visited values, depth 12, 1,000 keys per object or array elements, and 512
UTF-16 units per string or key. Malformed, cyclic, non-JSON, or oversized graphs
throw `invalid or oversized input`.

Results and diagnostics are `model_inferred`. This helper does not perform
general schema equivalence, validate runtime outputs, resolve schemas, call a
model provider, or exercise live integrations. Offline verification covers the
focused Vitest file only.
