# Offline OpenAPI 3.1 response dependentRequired fields

`compareOpenApiResponseDependentFields` compares caller-decoded OpenAPI 3.1 JSON
values. It reports lost direct `dependentRequired` trigger/companion pairs for
retained object properties on matching explicit `2xx` `application/json`
responses. This is a narrow static comparison, not a complete OpenAPI validator
or an overall API compatibility verdict. `complete` means only that the
supported subset was compared; an empty result does not establish API
compatibility. `inconclusive` emits one fixed code and suppresses all field
findings if either document is unsupported, malformed, incomplete or ambiguous,
or if output exceeds the diagnostic bound. Invalid, cyclic, non-JSON or
oversized graphs throw `invalid or oversized input`.

## Supported subset

The document must declare `openapi` matching `3.1.x`, a plain object `paths`
map, and optional plain object `info`. Paths and operations follow the bounded
subset in [openapi-response-properties.md](openapi-response-properties.md):
ASCII path keys beginning with `/`, the eight lowercase HTTP methods, optional
parameter arrays, optional operation IDs (at most 128 characters), and response
objects keyed by explicit three-digit HTTP status codes. Default responses,
ranges, references, extensions and malformed status keys are inconclusive.
Responses may contain only `description`, `content`, `headers` and `links`;
content and media entries must be inline objects with optional `schema`,
`example`, `examples` and `encoding`.

A candidate response must have an explicit `2xx` status and a unique
case-insensitive `application/json` media entry in both documents. Duplicate
case-insensitive JSON media types are inconclusive. If the new document keeps
an `application/json` media entry without a `schema`, the comparison is
inconclusive because the removal is ambiguous. Inline response schemas must
contain only `type: "object"` and optional `properties`, `required` and
`dependentRequired`. Property definitions must be inline objects with at most a
string `type`. Composition keywords (`allOf`, `anyOf`, `oneOf`, `not`),
references (`$ref`), `dependentSchemas`, `additionalProperties`, non-object
schemas, malformed `required` or `dependentRequired` entries, duplicate names,
and triggers or companions absent from `properties` make the whole comparison
inconclusive.

## Comparison semantics

Operations match by exact `(path, method)`, statuses by exact three-digit code,
and media types case-insensitively. Removed operations, statuses and media types
are outside this helper. For each matching response and each trigger property
listed in the old `dependentRequired` map:

- If the trigger is no longer present in the new schema's `properties`, it is
  skipped because it is not a retained object property.
- If the entire `dependentRequired` keyword is removed, the trigger is omitted
  from it, or its list is emptied, every companion formerly required for that
  retained trigger is checked.
- Reordered lists, newly added triggers and newly added companions produce no
  diagnostics.
- A companion that is absent from the new trigger's `dependentRequired` list
  but present in the new schema's unconditional `required` list is excluded.
- Otherwise, a `removed-dependent-required-response-property` diagnostic is
  emitted with `path`, lowercase `method`, `status`, `trigger`, `field` and
  `evidenceLevel: "static_tool"`.

Diagnostics are sorted deterministically by `path`, `method`, `status`,
`trigger` and `field` using UTF-16 code-unit order. Inputs are never mutated,
and examples or arbitrary schema values are never returned.

## Bounds and limits

Both decoded documents, including uninterpreted data, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Diagnostic output is bounded to 1,000 entries;
exceeding that cap returns `inconclusive` rather than silently truncating
findings.

This helper is internal and offline. It does not touch shared exports, runtime
wiring, network services, external validators (such as Spectral) or evidence
ceilings. It supports only direct top-level `dependentRequired` on inline
OpenAPI 3.1 `2xx` `application/json` object schemas; it does not evaluate
nested objects, OpenAPI 3.0.x, `dependentSchemas`, composition, conditional
keywords (`if`/`then`/`else`), or `$ref` targets. Its evidence ceiling is
`static_tool`.
