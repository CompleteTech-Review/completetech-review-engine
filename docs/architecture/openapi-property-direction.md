# Offline OpenAPI property direction comparators

`compareOpenApiRequestReadOnlyFlips` and `compareOpenApiResponseWriteOnlyFlips`
compare caller-decoded OpenAPI documents for directional access regressions that
property-presence checks miss:

- Request bodies: writable fields (`readOnly` omitted or `false`) becoming
  `readOnly: true`, even when `required` lists are unchanged.
- Explicit `2xx` responses: previously guaranteed readable fields (`writeOnly`
  omitted or `false`, required in their parent, and with no optional ancestor
  parent in `before`) becoming `writeOnly: true`, even when `required` lists
  are unchanged.

Both helpers are narrow static comparators with evidence ceiling
`static_tool`. They do not fetch external schemas, execute tool packs, invoke
Spectral or OpenAPI diff, or assert runtime rejection.

## Supported subset

- `openapi` version matching `3.0.x` or `3.1.x`
- Top-level `openapi`, optional plain-object `info`, `paths`, and optional
  `components.schemas`
- ASCII path keys beginning with `/`, the eight lowercase HTTP method keys, and
  explicit three-digit HTTP status codes for responses
- Case-insensitive `application/json` and `*+json` media types (duplicate media
  types that fold to the same canonical lowercase name are inconclusive)
- Inline object properties, nested `properties`, array `items` (represented as
  the `'[]'` segment), and exact local component references matching
  `#/components/schemas/<name>`

## Source locations and optional parents

Each confirmed diagnostic includes:

- `path`, `method`, (`status` on responses), `mediaType`, and nested
  `propertyPath`
- `beforeLocation` and `afterLocation` as RFC 6901 JSON Pointer strings (pointing
  to `#/components/schemas/...` when resolved from a shared component schema)
- `beforeRequired`, `afterRequired`, `hasOptionalParentBefore`,
  `hasOptionalParentAfter`, and `optionalParent`
- `evidenceLevel: 'static_tool'`

## Unresolved and conflicting schemas

Conflicting flags (`readOnly: true` and `writeOnly: true` on the same field),
composition keywords (`allOf`, `oneOf`, `anyOf`, `not`, or tuple `items` arrays),
and unsupported references (`$dynamicRef`, external or malformed `$ref`, missing
local targets, or recursive reference cycles) are recorded separately in
`unresolved` and are never emitted as confirmed flip diagnostics.

When `unresolved` is non-empty, `status` is `'inconclusive'` while unaffected
confirmed flips remain in `diagnostics`. When the document envelope itself is
invalid or unsupported, `status` is `'inconclusive'`, `diagnostics` is
`[{ code: 'inconclusive' }]`, and `unresolved` is empty.

Reverse changes (`readOnly: true` to writable on requests, `writeOnly: true` to
readable on responses) and newly introduced fields produce no diagnostics.

## Bounds and non-goals

Both input graphs are bounded to 20,000 visited values, depth 16 (matching
nested OpenAPI comparators such as `openapi-response-array-enums` and
`openapi-response-example-fit`), 1,000 keys or array elements per container, and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
required; cyclic or oversized inputs throw `invalid or oversized input`.

Inputs are not mutated. The helpers are internal to `@ctr/evidence` and are not
added to shared package exports.
