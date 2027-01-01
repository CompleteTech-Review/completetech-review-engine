# Offline OpenAPI response discriminator requiredness

`compareOpenApiResponseDiscriminatorRequired` compares caller-decoded OpenAPI JSON
values. It reports when a discriminator property that was explicitly required in
an inline JSON response object remains declared but is no longer required. The
result is narrow static evidence, not a complete OpenAPI validation or a
compatibility verdict. `inconclusive` emits one fixed diagnostic and suppresses
all findings when the supported comparison cannot be established.

## Supported comparison

Documents use OpenAPI 3.0.x or 3.1.x and the same bounded path, method, response,
and JSON media subset as
[`openapi-response-properties`](openapi-response-properties.md). Responses match
by exact path, lowercase method, and explicit three-digit success status. Only
`application/json` is considered. Schemas must be inline objects with
`type: "object"`, `properties`, optional `required`, and an explicit
`discriminator`. The discriminator has a nonempty `propertyName` and may have an
inline mapping of string targets. Its property must be declared in `properties`.
Properties use the same inline shape as the response properties comparator.

An absent `required` list means no properties are required. A non-array list,
non-string entry, duplicate entry, or name absent from `properties` makes the
comparison inconclusive. A malformed or conflicting discriminator declaration,
changed discriminator property name, unresolved reference, composed schema, or
other unsupported schema shape also makes it inconclusive. Schemas without a
discriminator are outside this comparison. A discriminator newly becoming
required produces no finding; only required-to-optional is reported. Mapping
contents are not resolved or used to decide requiredness, so an unchanged mapping
does not hide an optionalization finding.

Findings include the exact retained path, method, status, property name, and
`evidenceLevel: 'static_tool'`, in deterministic path/method/status/property
order. Removed operations, statuses, media entries, and discriminator
declarations are outside this comparison. Inputs are not mutated and no network
access or reference resolution occurs.

Both documents, including uninterpreted data, are bounded to 20,000 visited
values, depth 12, 1,000 keys per object or elements per array, and 512 UTF-16
units per string or key. Invalid, cyclic, non-JSON, or oversized graphs throw
`invalid or oversized input`. The caller remains responsible for complete
decoding, duplicate JSON key detection, provenance, and revision binding. This
helper does not run Spectral or OpenAPI diff and does not claim tests, drills, or
load tests ran.
