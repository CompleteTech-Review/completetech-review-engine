# Offline OpenAPI response header media changes

`compareOpenApiResponseHeaderMedia` compares caller-decoded OpenAPI documents. It
is a bounded internal static comparator, not a complete OpenAPI validator or an
API compatibility verdict. `complete` covers only the supported inline header
subset. Unsupported or ambiguous documents produce one fixed inconclusive
diagnostic; invalid, cyclic, non-JSON or oversized inputs throw
`invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x` or `3.1.x`, plain objects and dense arrays. Paths
begin with `/` and use the bounded ASCII path form; operations use the eight
lowercase HTTP method names and explicit three digit response status codes.
Responses and headers are inline objects. Header names are bounded tokens and
match case-insensitively. A header may declare either `schema` or `content`, not
both. For this comparison, a content declaration has exactly one bare concrete
media type key and an inline media object. Wildcards, parameters, malformed
media names, multiple media entries, duplicate case-insensitive header names,
references, extensions and unsupported shapes are inconclusive. `Content-Type`
headers are validated but excluded from comparison.

## Comparison semantics

Operations match by exact path and method, responses by exact status and headers
by lowercase identity. When a header survives on the same response, a declared
media type that is removed or replaced produces a
`lost-response-header-media-type` diagnostic with the old lowercase media type
and `static_tool` evidence. A transition from content to schema is treated as
loss of the declared media type. Header additions, removals, schema-only
changes, response or operation removals, and media type additions produce no
finding. Diagnostics sort by path, fixed method order, status and header.
Header removal, requiredness and schema compatibility belong to other review
checks and are outside this module.

## Bounds and limits

Both entire decoded values are bounded to 20,000 visited values, depth 12,
1,000 keys per object or elements per array, and 512 UTF-16 units per string or
key. Examples and schema contents are bounded but not interpreted. Inputs are
not mutated and output contains no examples or schema payloads.

Callers must provide complete trustworthy documents and detect duplicate JSON
keys lost during parsing. This helper does not resolve references, run an
OpenAPI tool, integrate with sandbox execution, authenticate provenance, or
verify server behavior. Those remain unverified without sandbox integration.
