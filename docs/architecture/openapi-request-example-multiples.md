# Offline OpenAPI request example multipleOf comparator

`compareOpenApiRequestExampleMultiples` is an internal offline sibling comparator to
`compareOpenApiResponseExampleFit` in `@ctr/evidence`. It compares two caller-decoded
JSON OpenAPI documents and reports when a retained inline named JSON request example
value ceases to satisfy a declared numeric `multipleOf` constraint on a retained
`(path, method, mediaType)` combination.

A finding is reported only when the exact same numeric example value is present in
both `before` and `after`, satisfied the previous applicable constraint (including
when `multipleOf` or the property itself was previously omitted), and fails the new
`multipleOf` constraint. Diagnostics omit example payloads, numeric values,
divisors, summaries, and descriptions.

`complete` means only that supported inline named request examples and top-level
numeric `multipleOf` constraints were compared within the documented subset; an
empty result never establishes full schema or API compatibility. `inconclusive`
emits one fixed code and suppresses all diagnostics when either document is
unsupported, incomplete, ambiguous, uses unsupported references or composition, or
contains an invalid `multipleOf` divisor. Invalid, cyclic, non-JSON, or oversized
graphs throw the fixed error `invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.0.x` or `3.1.x`), `paths`, and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits,
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys. Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters), optional plain
object `responses` (ignored), and optional plain object `requestBody`.

`requestBody` may contain only optional string `description`, optional boolean
`required`, and required plain object `content`. `requestBody` references (`$ref`)
are `inconclusive`. `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings differing
only by case are `inconclusive`. JSON media types (`application/json` and
`application/*+json`) are matched case-insensitively and emitted in canonical
lowercase.

When a JSON media entry declares a `schema`, it must be an inline plain object with
`type: 'object'`, plain object `properties`, optional unique string array
`required`, and optional boolean `additionalProperties`. Composition keywords
(`oneOf`, `anyOf`, `allOf`, `not`) and references (`$ref`, `$dynamicRef`) on
schemas or properties are `inconclusive`.

Each top-level property schema without `multipleOf` (and without composition or
references) is ignored. When `multipleOf` is present, the property schema must be an
inline plain object containing only `type` (`number` or `integer`) and a finite
positive number `multipleOf`. Zero, negative, non-finite, or non-numeric divisors
are `inconclusive`.

Named entries under `examples` with `$ref` or `externalValue` are treated as
unavailable and skipped without resolving URLs or references. Inline example entries
may contain only optional string `summary`, optional string `description`, and
optional plain object `value`.

## Exact decimal arithmetic and comparison semantics

Numeric checks convert finite JavaScript numbers into bounded canonical base-10
representations (`mantissa * 10^exp` with `BigInt` mantissa, trailing zeros
stripped, at most 32 significant digits, string length at most 64, and exponent
magnitude at most 400). Divisibility is checked with exact `BigInt` modular
arithmetic so `0.3` remains a multiple of `0.1`, `-0` equals `0`, negative values
are supported, and scientific notation is handled without floating-point rounding
drift.

Operations match by exact `(path, method)`, media types match case-insensitively
on JSON media types, examples match by exact name (reordering does not affect
matching), and properties match by exact top-level property name. Changed example
values, preexisting violations (already invalid in `before`), renamed or removed
examples, absent properties, responses, and schema-only narrowing without matching
examples produce no diagnostic.

Each finding contains:

- `code`: `'invalid-request-example-multiple-of'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `mediaType`: canonical lowercase JSON media type
- `exampleName`: exact retained example name
- `property`: exact top-level property name
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method (fixed HTTP method
order), canonical media type, example name, and property. Inputs are not mutated.

This helper performs no parsing, I/O, or provenance verification itself; it assumes
the caller supplies trustworthy decoded documents that already meet repository
provenance requirements before treating findings as `static_tool` evidence. The
evidence ceiling is `static_tool` and never implies that runtime or client tests
ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to
20,000 visited values, depth 16, 1,000 keys per object or elements per array, and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected.

There is no URL or `$ref` resolution, no response comparison, no schema-only
narrowing check, no general JSON Schema validation, no network access, and no
integration with package exports, manifests, execution, UI, or policy.
