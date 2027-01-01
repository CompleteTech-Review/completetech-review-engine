# Offline OpenAPI response example multiples

`compareOpenApiResponseExampleMultiples` is an internal offline sibling
comparator to `compareOpenApiResponseExampleFit` in `@ctr/evidence`. It compares
two caller-decoded JSON OpenAPI documents and reports when a retained inline
`application/json` example on a retained success (`2xx`) response newly violates
an explicit integer `multipleOf` constraint with a positive safe integer
divisor.

Diagnostics omit example bodies, summaries, descriptions, numeric values and
divisors so sensitive sample contents are never echoed.

`complete` means only that supported inline JSON examples and safe integer
`multipleOf` constraints were checked within the documented subset; an empty
result never establishes full schema or API compatibility. `inconclusive` emits
one fixed code with a fixed `reason` and suppresses all diagnostics when either
document is unsupported, incomplete, ambiguous or uses unsupported composition,
references, fractions or unsafe integers. Invalid, cyclic, non-JSON or oversized
graphs throw the fixed error `invalid or oversized input`.

## Supported fragment and input assumptions

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys. Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters) and
required plain object `responses`. Operations with `requestBody` return
`inconclusive` (`incomplete-observation`); request constraints are never
reinterpreted.

Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
`default`, range declarations (`2XX`), `$ref`, extensions and malformed status
keys are `inconclusive`. Only `2xx` success responses are inspected for
`application/json` content and examples.

Response `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive` (`ambiguous-media-type`).
`application/json` is matched case-insensitively. Its `schema` must be an inline
plain object with `type: 'object'`, plain object `properties`, optional unique
string array `required` and optional boolean `additionalProperties`. Composition
keywords (`oneOf`, `anyOf`, `allOf`, `not`) and `$ref` on schemas or
properties are `inconclusive` with `unsupported-composition` or
`unsupported-reference`.

Each top-level property schema without `multipleOf` (and without composition or
`$ref`) is ignored. When `multipleOf` is present, the property schema must be an
inline plain object with `type: 'integer'`, a positive safe integer
`multipleOf` divisor, and optional finite numeric range bounds (`minimum`,
`maximum`, `exclusiveMinimum`, `exclusiveMaximum`). Fractional divisors return
`inconclusive` (`unsupported-fraction`), and non-positive or unsafe divisors
return `inconclusive` (`unsupported-divisor`).

On each `application/json` media type object:

- Only inline `example` (singular) OR `examples` (plural) may be present. When
  both appear on the same media object, the result is `inconclusive`
  (`ambiguous-example-source`).
- A singular `example` must be a plain object and is reported with
  `exampleSource: 'example'` and `exampleName: null`.
- Named entries under `examples` with `$ref` or `externalValue` are treated as
  unavailable and skipped without resolving URLs or references. Inline named
  entries may contain only optional string `summary`, optional string
  `description`, and optional plain object `value`, and are reported with
  `exampleSource: 'examples'` and `exampleName`.

## Checking semantics and evidence ceiling

Operations match by exact `(path, method)`, success responses match by exact
`2xx` status string, media type matches `application/json` case-insensitively,
examples match by exact source and name, and properties match by exact top-level
property name. Absent optional fields and preexisting mismatches (already
invalid in `before`) produce no diagnostic.

Zero and negative safe integers are checked using exact IEEE 754 remainder
semantics (`value % divisor === 0`), including values near
`Number.MAX_SAFE_INTEGER` and `Number.MIN_SAFE_INTEGER`. Strings, booleans,
`null`, arrays and objects are never coerced and are treated as non-conforming
violations. Fractional example numbers return `inconclusive`
(`unsupported-fraction`), and numbers outside the safe integer range return
`inconclusive` (`unsupported-integer-range`).

Each violation finding contains:

- `code`: `'invalid-response-example-multiple'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit `2xx` status string
- `mediaType`: `'application/json'`
- `exampleSource`: `'example' | 'examples'`
- `exampleName`: exact example name or `null` for singular `example`
- `property`: exact top-level property name
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method, status,
example source, example name and property. Inputs are not mutated.

This helper performs no parsing, I/O or provenance verification itself; it
assumes the caller supplies trustworthy decoded documents that already meet
repository provenance requirements before treating findings as `static_tool`
evidence. The evidence ceiling is `static_tool` and never implies that runtime
or client tests ran.

## Evaluation fixture and bounds

`fixtures/evaluation/openapi-response-example-multiples-v1/corpus.json` holds
local seeded, clean and uncertain cases with independent labels by operation,
property and diagnostic coordinates. Precision and recall are scored locally in
the unit test with uncertainty cases tracked separately. External evaluation
floors and owner quality targets remain open.

Both decoded inputs, including ignored or unavailable sections, are bounded to
20,000 visited values, depth 16, 1,000 keys per object or elements per array and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected.

There is no URL or `$ref` resolution, no general JSON Schema validation, no
network access and no integration with package exports, manifests, execution, UI
or policy.
