# ModelGuard array items and contains fit check

`compareModelArrayContainsItemFit` in
`packages/evidence/src/model-array-contains-item-fit.ts` is an internal offline
helper that compares caller-decoded before and after ModelGuard object schemas
and detects newly empty homogeneous array domains caused by the interaction of
`items`, `contains`, length bounds (`minItems`, `maxItems`), and match-count
bounds (`minContains`, `maxContains`).

## Supported subset and conflict rules

Both inputs must be plain JSON object schemas (`type: "object"`, `properties`,
optional `required`) with matching optional `$schema` dialects (omitted on both,
or both `https://json-schema.org/draft/2020-12/schema` or
`https://json-schema.org/draft/2019-09/schema`). Nested objects and simple
primitive sibling properties are traversed; structural kind changes on a
retained path return `inconclusive`.

Array nodes must be homogeneous arrays allowing repetition:

- `items` must be a single schema object with an explicit non-empty finite
  primitive `enum` (and optional primitive `type` or unique primitive type
  union).
- `uniqueItems` must be omitted or `false`. Arrays with `uniqueItems: true`,
  `prefixItems`, array-form `items`, or `additionalItems` return `inconclusive`
  so tuple and uniqueness checks stay separate.
- When `contains` is present, it must also declare an explicit non-empty finite
  primitive `enum` (with optional `type`). Under Draft 2019-09 and 2020-12,
  omitted `minContains` defaults to `1`; explicit `minContains: 0` requires no
  matches; `minContains` and `maxContains` are ignored as metadata when
  `contains` is absent.
- Primitive identity follows JSON Schema value semantics: `null`, `boolean`,
  `string`, and JSON `number` values are strictly distinct (`null` never matches
  `false`, `'null'`, or `0`), while `integer` and `number` share JSON numeric
  identity (`1` matches `1.0`; `-0` equals `0`). When `type` is present, enum
  members outside the declared primitive types are excluded from the effective
  domain.

With repetition allowed and valid standalone intervals (`minItems <= maxItems`
and, when `contains` is present, `effectiveMinContains <= maxContains`), an
array domain is empty if and only if at least one of the following holds:

- `no-matching-items`: `contains` is present, `matchingItemCount === 0`, and
  `effectiveMinContains > 0` (incompatible enums cannot supply the required
  match count).
- `max-items-below-min-contains`: `contains` is present and
  `maxItems < effectiveMinContains` (maximum array length cannot fit enough
  matching items).
- `min-items-exceeds-max-contains`: `contains` is present, every allowed item
  matches `contains` (`nonMatchingItemCount === 0`, `matchingItemCount > 0`),
  and `effectiveMinItems > maxContains` (mandatory length forces more matches
  than `maxContains` allows). When at least one non-matching item is allowed,
  a mixed array can pad mandatory length and remains satisfiable.
- `empty-item-domain`: `allowedItemCount === 0` (all `items.enum` entries are
  excluded by `items.type`) and `effectiveMinItems > 0`.

Diagnostics are emitted only for domains that are newly empty in `after` (either
satisfiable in `before` or newly added in `after`). Already-empty domains and
domains repaired in `after` emit no newly-empty finding. Each diagnostic
includes the property path, path-level `required` flag, and the governing
`bounds` (domain counts plus declared and effective bounds, including
`minContainsImplicit`).

## Bounds and determinism

Both decoded graphs are validated before traversal against fixed limits:

- At most `20,000` visited values per schema
- Maximum nesting depth `12`
- At most `1,000` keys per object or elements per array
- At most `512` UTF-16 code units per string or key
- At most `256` entries per `enum` array
- At most `256` emitted diagnostics

Malformed, cyclic, non-JSON, sparse, accessor-backed, or oversized inputs;
duplicate or empty enums; invalid or inverted standalone intervals
(`minItems > maxItems`, `effectiveMinContains > maxContains`); compositions
(`allOf`, `anyOf`, `oneOf`, `not`); `$ref`; unknown keywords; and results
exceeding the diagnostic cap return `status: "inconclusive"` with a single
`inconclusive` diagnostic and no partial findings. Object keys, `required`,
`type`, and `enum` arrays are normalized so reordered inventories produce
identical sorted diagnostics without mutating inputs.

## Evidence limits and verification

All results and diagnostics carry `evidenceLevel: "model_inferred"` and
validator version `1.0.0`. This private helper operates solely on
caller-decoded schemas offline. It does not parse raw JSON (so duplicate object
keys discarded before decoding cannot be seen), resolve `$ref` or compositions,
sample or call a model, validate runtime model outputs, wire into the ModelGuard
runtime, or export a public package API. Passing unit tests prove only this
bounded static check and do not imply that CI suites, drills, or live ModelGuard
reviews ran.

Focused offline verification:

```sh
pnpm --filter @ctr/evidence exec vitest run test/model-array-contains-item-fit.test.ts --maxWorkers=1 --disableConsoleIntercept
```
