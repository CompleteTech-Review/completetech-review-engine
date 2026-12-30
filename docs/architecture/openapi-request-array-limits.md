# Offline OpenAPI request array limits

`compareOpenApiRequestArrayLimits` compares caller decoded OpenAPI documents. It
is a narrow structural comparator, not an OpenAPI validator or compatibility
verdict. `complete` means that the documented subset was interpreted; an empty
result does not prove compatibility. Unsupported input emits one fixed
`inconclusive` diagnostic and suppresses partial findings. Invalid, cyclic,
non-JSON or oversized decoded graphs throw `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Paths use the bounded ASCII form from the neighboring request
comparators. Path items support optional parameter arrays and the eight
lowercase HTTP methods. Operations support optional parameter arrays, an
optional object `responses`, an optional string `operationId` of at most 128
characters, and an optional request body. Operations match by exact path and
method.

A request body supports optional string `description`, optional boolean
`required`, and a plain `content` object. Only `application/json` participates;
its media object contains only `schema`. The body schema is an inline object
schema with optional `properties` and `required`. Properties may use the inline
schema subset `type`, `properties`, `required`, `items`, `minItems` and
`maxItems`. Types are `object`, `array`, `string`, `number`, `integer` and
`boolean`. Object properties and array items are recursively checked against
this same subset. References, composition keywords, unknown schema keywords,
invalid required names, and unsupported shapes are inconclusive. No references
are resolved and no network access occurs.

Array limits must be non-negative safe integers. An omitted `minItems` means
zero; an omitted `maxItems` means no upper bound. A range where minimum exceeds
maximum is contradictory and inconclusive. Zero is preserved as a real explicit
maximum and as the default minimum, so a newly stated `minItems: 0` is not a
restriction.

## Comparison semantics

For a property retained as an array on both sides of a retained operation, an
increased minimum emits `tightened-min-items` and a decreased or newly stated
maximum emits `tightened-max-items`. Relaxed and removed limits produce no
diagnostic. Newly added properties, removed properties, non-array properties,
new or removed operations, and operations without an eligible JSON object
schema do not produce findings. A property whose schema changes between array
and non-array is not compared. Diagnostics include path, method, property,
explicit before limit when one exists, after limit and `static_tool` evidence.
They are sorted deterministically by path, method, property and code. Inputs
are not mutated and diagnostics do not include schema payloads.

Both entire decoded values, including ignored fields and schemas, are bounded
to 20,000 visited values, depth 12, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected.

## Limits

The caller must provide trustworthy complete documents, detect duplicate JSON
keys lost during parsing, authenticate execution, and bind documents to the
correct repository and revisions. This helper does not run Spectral or OpenAPI
diff, resolve references, fetch resources, integrate with a sandbox or establish
runtime compatibility. It does not claim that tests, drills or load tests ran.
Issue #509's Tier 0 sandbox, pinned tool execution, normalization and evidence
mapping remain open for the integration owners. This internal pure comparator
is not exported through the shared package entry point.
