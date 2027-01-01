# Offline OpenAPI parameter example array size comparison

`compareOpenApiParameterExampleArraySize` is an internal offline comparator in
`@ctr/evidence` sibling to `compareOpenApiParameterEnums`. It compares named
inline examples on retained array query parameters against effective `minItems`
and `maxItems` after resolving path-level inheritance and operation overrides.
It is a narrow offline component interpretation of issue #509, not a complete
OpenAPI validator or a compatibility verdict.

`complete` means only that supported named inline array examples were checked
on retained array query parameters across matched `(path, method)` pairs within
the documented subset; an empty result never establishes API compatibility.
`inconclusive` emits a fixed code and suppresses all diagnostics when either
document is unsupported, incomplete, ambiguous, contains references,
content-based parameter alternatives, non-array example values or contradictory
bounds. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset

The supported document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional
plain object `info`. Path keys begin with `/` and contain only ASCII letters,
digits, `_ . / { } ~ -`. Path items contain only optional array `parameters` and
the eight lowercase OpenAPI method keys (`get`, `put`, `post`, `delete`,
`options`, `head`, `patch`, `trace`). Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters), optional
plain object `responses` and optional plain object `requestBody`.

`requestBody` objects are accepted so request body examples stay separate from
parameter-level examples and are never compared here. References, extensions and
other fields at the document, path or operation levels return `inconclusive`.

Parameters are inline plain objects containing only `name`, `in`, optional
boolean `required`, optional string `description`, optional string `style`,
optional boolean `explode`, optional plain object `schema` and optional plain
object `examples`. Locations are `query`, `header`, `path` or `cookie`. Names
match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Path parameters require
`required: true`. Duplicate `(name, location)` pairs in a single list return
`inconclusive`. Operation parameters replace inherited path-level parameters
with the same name and location. Duplicate detection, overrides and matching
ignore case for header names only; `query`, `path` and `cookie` names are
case-sensitive. Reserved headers (`Accept`, `Content-Type`, `Authorization`)
are ignored regardless of case at both levels.

Content-based parameter alternatives (`content`), parameter `$ref`, and
unsupported parameter keywords (including singular `example` and `x-*`
extensions) return `inconclusive`.

## Schema bounds and example semantics

Only retained `query` parameters with an inline `type: 'array'` schema are
compared. Non-array query parameters with an inline scalar/object/null `type`
(and no `$ref` or composition keywords) and non-query parameters are ignored.

A supported array schema contains only `type`, optional plain object `items`,
optional `minItems`, optional `maxItems`, optional boolean `uniqueItems` and
optional string `description`. Composition keywords (`oneOf`, `anyOf`, `allOf`,
`not`) and `$ref` on the schema or `items` return `inconclusive`. Examples
attached to `items` (`items.example`, `items.examples`) are kept separate and
never evaluated as parameter-level examples.

Effective `minItems` defaults to `0` when omitted; effective `maxItems`
defaults to `null` (unbounded). Both must be non-negative safe integers when
present. Contradictory limits (`minItems > maxItems`) return `inconclusive`.

Named inline examples under `parameter.examples` must be plain objects
containing only optional string `summary`, optional string `description` and
required array `value`. Entries using `$ref`, `externalValue`, missing `value`
or non-array `value` (such as serialized strings like `'a,b,c'`) return
`inconclusive`; serialized wire values are never inferred.

Operations match by exact `(path, method)` pair, never `operationId`. On each
retained array query parameter and each example name present in both documents,
a diagnostic is emitted only when:

1. The example array value is deeply unchanged between `before` and `after`.
2. The example length fit the effective `minItems` / `maxItems` in `before`.
3. The example now falls below a raised `minItems` (`reason: 'below-min-items'`)
   or exceeds a tightened or newly introduced `maxItems`
   (`reason: 'above-max-items'`).

Pre-existing invalid examples and corrected or modified examples produce no
diagnostics. Each diagnostic carries:

- `code`: `'parameter-example-out-of-bounds'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in: 'query' }`
- `exampleName`: example key name
- `reason`: `'below-min-items' | 'above-max-items'`
- `actualLength`: array length of the unchanged example
- `before`: `{ minItems, maxItems }`
- `after`: `{ minItems, maxItems }`
- `evidenceLevel`: `'static_tool'`

Diagnostics are emitted in deterministic code-unit order by path, canonical
method order, parameter identity and example name. Inputs are not mutated.

## Bounds and non-goals

Each document is bounded to 20,000 visited values, depth 16, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected.

There is no network access, external reference resolution or shared package
export. This helper does not run Spectral or OpenAPI diff and does not integrate
with the sandbox, manifest, CI, UI or live systems.
