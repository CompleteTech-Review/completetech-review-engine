# Offline OpenAPI response array bounds

`compareOpenApiResponseArrayBounds` compares caller-decoded JSON values and
reports static evidence about inline response array length constraints. It is a
narrow internal comparator, not an OpenAPI validator or a compatibility verdict.
`complete` means this supported subset was compared; no diagnostic does not
establish compatibility. Unsupported or ambiguous input returns one fixed
`inconclusive` diagnostic. Invalid, cyclic, non-JSON or oversized inputs throw
`invalid or oversized input`.

## Supported inputs

Documents use OpenAPI 3.0.x or 3.1.x, plain `paths`, the eight lowercase HTTP
method names, and explicit three digit response status keys. Only inline
responses and media objects are inspected. A successful response may have
content keyed by a media type. Its schema subset supports plain object schemas,
inline `properties`, inline array `items`, and `minItems` and `maxItems`, plus
the listed descriptive and scalar constraint keywords in the implementation.
Nested object property names are reported as dot separated paths. A missing
`minItems` means zero; a missing `maxItems` means unbounded. Bounds must be
nonnegative safe integers, and a minimum greater than a maximum is inconclusive.

References, composition keywords (`allOf`, `anyOf`, `oneOf`, `not`), unknown
schema keywords, malformed schema shapes, default or range response keys,
extensions and unsupported document shapes are not resolved and make the
comparison inconclusive. If the same property has different bounds across
response media types, the comparison is inconclusive. Request bodies are
outside the comparison. Only explicit 2xx responses are considered.

## Comparison

Arrays match by exact path, method, response status and property path. An array
is reported when its new minimum is lower or its new maximum is higher than
before. Removing an explicit maximum counts as a higher unbounded maximum;
removing an explicit minimum is compared with the default zero. Tightening,
unchanged arrays, added arrays, removed operations, removed statuses and
non-success responses do not produce this diagnostic. Diagnostics retain both
effective old and new limits and carry `static_tool` evidence. They do not
assert client failures. Output order is stable by path, method, status and
property. Inputs are not mutated and unsupported data is never echoed.

## Limits

Both entire decoded documents, including ignored values, are bounded to 20,000
visited values, depth 12, 1,000 object keys or array elements, and 512 UTF-16
units per string or key. The caller must provide complete documents and detect
duplicate JSON keys lost during parsing. This helper does not resolve references
or composition, inspect request schemas, execute sandbox checks, or establish
runtime behavior, client failures, or broad API compatibility. It does not
change package exports or publication behavior.
