# Offline OpenAPI response example array bounds

`compareOpenApiResponseExampleArrayBounds` is an internal offline sibling comparator to
`compareOpenApiResponseExampleFit` in `@ctr/evidence`. It compares two caller-decoded
JSON OpenAPI documents and reports when a retained inline named `application/json`
example on a retained success (`2xx`) response newly violates a declared `minItems` or
`maxItems` bound on a top-level array property.

Each diagnostic distinguishes whether the violation came from a changed example array
count (`example-changed`), a tightened or newly added schema bound (`bound-tightened`),
or both together (`example-and-bound-changed`). Diagnostics include only structural
identifiers, bound metadata, and item counts; example payload values, array elements,
summaries, and descriptions are never emitted.

`complete` means only that supported inline named examples and top-level array bounds
were compared within the documented subset; an empty result never establishes full
schema or API compatibility. `inconclusive` emits one fixed code and suppresses all
diagnostics when either document is unsupported, incomplete, ambiguous, or uses
unsupported composition or references. Invalid, cyclic, non-JSON, or oversized graphs
throw the fixed error `invalid or oversized input`.

## Supported subset and input assumptions

Operation, status, media type, and example identity follow
`openapi-response-example-fit`:

- Document has `openapi` (`3.0.x` or `3.1.x`), `paths`, and optional plain object
  `info`.
- Path keys begin with `/` and contain only ASCII letters, digits, and `_ . / { } ~ -`.
  Path items contain only optional array `parameters` and the eight lowercase HTTP
  method keys. Operations contain only optional array `parameters`, optional string
  `operationId` (at most 128 characters), and required plain object `responses`.
- Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
  `default`, range declarations (`2XX`), `$ref`, extensions, and malformed status keys
  return `inconclusive`. Only `2xx` success responses are inspected.
- Response `content` keys must be bare concrete media type tokens (`type/subtype`)
  without parameters or wildcards, and duplicate spellings differing only by case are
  `inconclusive`. `application/json` is matched case-insensitively.
- Its `schema` must be an inline plain object with `type: 'object'`, plain object
  `properties`, optional unique string array `required`, and optional boolean
  `additionalProperties`. Composition keywords (`oneOf`, `anyOf`, `allOf`, `not`) and
  `$ref` on schemas, properties, or `items` return `inconclusive`.
- Top-level properties whose `type` is neither `'array'` nor an array of types and that
  omit `minItems` and `maxItems` are ignored. Properties specifying `minItems` or
  `maxItems` without `type: 'array'`, multi-type arrays (such as `['array', 'null']`),
  tuple or containment keywords (`prefixItems`, `additionalItems`, `contains`,
  `unevaluatedItems`), negative/non-integer/unsafe bounds, or `minItems > maxItems`
  return `inconclusive`.
- Supported array property schemas may contain only `type: 'array'`, optional plain
  object `items` (without `$ref` or composition), optional non-negative safe integer
  `minItems`, and optional non-negative safe integer `maxItems`.
- Named entries under `examples` with `$ref` or `externalValue` are treated as
  unavailable and skipped without resolving URLs or remote references. Inline example
  entries may contain only optional string `summary`, optional string `description`,
  and optional plain object `value`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, success responses match by exact `2xx`
status string, media type matches `application/json` case-insensitively, examples
match by exact example name, and properties match by exact top-level property name.
Identically named examples on different status codes are compared independently.

Bound checks are inclusive: an array passes when `minItems <= length <= maxItems`.
Empty arrays fail `minItems >= 1` and pass `minItems: 0` and `maxItems: 0`. Removed
examples, renamed examples, absent properties, and non-array example values for array
properties produce no diagnostic. Pre-existing violations of the same bound (already
violating in `before`) are suppressed, while a newly violated sibling bound on the
same property is still reported.

Each finding contains:

- `code`: `'invalid-response-example-array-bounds'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit `2xx` status string
- `mediaType`: `'application/json'`
- `exampleName`: exact retained example name
- `property`: exact top-level property name
- `bound`: `'minItems'` or `'maxItems'`
- `limit`: declared integer bound in `after`
- `itemCount`: example array length in `after`
- `cause`: `'example-changed'`, `'bound-tightened'`, or `'example-and-bound-changed'`
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on `path`, `method`, `status`,
`exampleName`, `property`, and `bound` (`maxItems` before `minItems`). Inputs are not
mutated.

This helper performs no parsing, I/O, or provenance verification itself; it assumes the
caller supplies trustworthy decoded documents that already meet repository provenance
requirements before treating findings as `static_tool` evidence. The evidence ceiling
is `static_tool` and never implies that runtime, contract, or client tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to 20,000
visited values, depth 16, 1,000 keys per object or elements per array, and 512 UTF-16
units per string or key. Plain JSON objects and dense arrays are expected.

There is no URL or `$ref` resolution, no general JSON Schema validation, no nested
array or item-level validation, no network access, and no integration with package
exports, manifests, execution, UI, or policy.
