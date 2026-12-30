# Offline OpenAPI parameter bound narrowing

`compareOpenApiParameterBounds` is a sibling comparator to
`compareOpenApiParameterEnums` in `@ctr/evidence`. It compares two
caller-decoded JSON values and reports narrowed inclusive numeric bounds
(`minimum`, `maximum`) and string length bounds (`minLength`, `maxLength`) on
retained same-type parameters for operations present in both documents. It is a
narrow offline component interpretation of issue #509, not a complete OpenAPI
validator or a compatibility verdict.

`complete` means only that supported inline bounds were compared across retained
same-type parameters on matched `(path, method)` pairs within the documented
subset; an empty result never establishes API compatibility. `inconclusive`
emits a fixed code and suppresses all narrowing diagnostics when either document
is unsupported, incomplete, ambiguous, contradictory, changes a parameter type,
or contains a reference or unsupported schema on a retained parameter. Invalid,
cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset

Document shape, operation identity, parameter matching, reserved header handling
and bounded traversal follow `compareOpenApiParameterEnums`:

- `openapi` (`3.0.x` or `3.1.x`), `paths`, and optional plain object `info`.
- Path keys begin with `/` and contain only ASCII letters, digits,
  `_ . / { } ~ -`.
- Path items allow only optional array `parameters` and the eight lowercase
  OpenAPI methods (`get`, `put`, `post`, `delete`, `options`, `head`, `patch`,
  `trace`).
- Operations allow only optional array `parameters`, optional string
  `operationId` (at most 128 characters) and optional plain object `responses`.
  `requestBody`, references, extensions and other fields make the comparison
  `inconclusive`.
- Parameters are inline plain objects with only `name`, `in`, optional boolean
  `required` and optional plain object `schema`. Locations are `query`,
  `header`, `path` and `cookie`; path parameters require `required: true`.
- Duplicate `(in, name)` entries in a single parameter list are `inconclusive`.
  Operation parameters replace inherited path-level parameters with the same
  identity. Header names match case-insensitively; `query`, `path` and `cookie`
  names are case-sensitive. Reserved headers (`Accept`, `Content-Type`,
  `Authorization`) are ignored regardless of case, while same-name parameters in
  other locations remain compared.

## Bound extraction and comparison semantics

Supported parameter schemas are inline plain objects:

- Numeric (`type: 'integer'` or `'number'`): allows only `type`, optional
  finite `minimum`, and optional finite `maximum` (`-0` normalized to `0`).
  `minimum > maximum` is contradictory and treated as `inconclusive`.
- String (`type: 'string'`): allows only `type`, optional safe non-negative
  integer `minLength`, and optional safe non-negative integer `maxLength` (`-0`
  normalized to `0`). `minLength > maxLength` is contradictory and treated as
  `inconclusive`.

Missing schemas, `$ref`, composition keywords (`oneOf`, `anyOf`, `allOf`,
`not`), `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `enum`,
`nullable`, `pattern`, `format`, other extra keywords, malformed bound values
and cross-type changes on retained parameters return `inconclusive`.

Operations match by exact `(path, method)` pair, never `operationId`. Removed
or added operations and dropped or added parameters produce no diagnostics. On
each retained same-type parameter, declared bounds are compared verbatim:

- Lower bounds (`minimum`, `minLength`): absent to present emits
  `change: 'added'` with `previousBound: null`; higher value emits
  `change: 'stricter'`; equal, lower or removed values are ignored.
- Upper bounds (`maximum`, `maxLength`): absent to present emits
  `change: 'added'` with `previousBound: null`; lower value emits
  `change: 'stricter'`; equal, higher or removed values are ignored.

Each finding reports:

- `code`: `'narrowed-parameter-bound'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in }` using the effective spelling from the new document
- `schemaType`: `'integer' | 'number' | 'string'`
- `bound`: `'minimum' | 'maximum' | 'minLength' | 'maxLength'`
- `change`: `'added' | 'stricter'`
- `previousBound`: `number | null`
- `nextBound`: `number`
- `evidenceLevel`: `'static_tool'`

Findings are emitted in deterministic code-unit order by path, method order,
parameter identity and lower bound before upper bound. Inputs are not mutated.

## Bounds and non-goals

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Error and
diagnostic outputs never echo unsupported data.

There is no network access, external reference resolution, body schema
comparison or generated client change. This helper does not run Spectral or
OpenAPI diff and does not integrate with the sandbox, manifest, shared exports,
CI, UI or live systems.
