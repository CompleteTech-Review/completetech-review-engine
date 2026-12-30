# Offline OpenAPI request property delta

`compareOpenApiRequestProperties` compares caller-decoded OpenAPI documents. It
is an internal, narrow comparator, not a complete OpenAPI validator or a
compatibility verdict. `complete` covers only the documented subset; an empty
result does not establish API compatibility. `inconclusive` emits one fixed
code and suppresses change diagnostics when a supported document shape cannot
be interpreted. Invalid, cyclic, non-JSON or oversized graphs throw the fixed
error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Paths use the same bounded ASCII path form as the operation
delta. Path items contain only optional parameter arrays and the eight
lowercase HTTP method keys. Operations contain only optional parameter arrays,
optional response objects, optional string operation IDs (at most 128
characters), and optional request bodies. Operations match by exact path and
method.

A request body is an inline object containing only optional string
description, optional boolean `required` and a plain `content` object. A body
participates only when it has an `application/json` media entry with an inline
media object containing only `schema`. That schema must be an inline object
schema with `type: object`, optional plain object `properties`, and optional
array `required` containing unique strings. Property schemas are bounded but
not interpreted. References, composition keywords, invalid required entries,
and additional schema keywords are unsupported and make the comparison
inconclusive. The comparator does not resolve references.

## Comparison semantics

For each operation retained at the same path and method, when both sides have
supported inline `application/json` object schemas, the comparator compares
their top-level `required` name sets. Every name required after but not before
produces `new-required-request-property` with the path, method, property name
and `static_tool` evidence level. This includes an existing optional property
becoming required and a newly introduced required name. Required list order
has no meaning. Optional property additions, new operations, removed
operations, and operations lacking an eligible JSON schema on either side
produce no diagnostic. Request-body presence and media type changes are left
to separate comparators. Responses are not compared.

Diagnostics have deterministic path, method and property ordering. Inputs are
not mutated. The helper is internal to `@ctr/evidence` and is not added to
shared exports.

## Bounds and non-goals

Both entire decoded values, including uninterpreted property schemas and
unsupported data, are bounded to 20,000 visited values, depth 12, 1,000 keys
per object or elements per array, and 512 UTF-16 units per string or key. Plain
JSON objects and dense arrays are expected. Error and diagnostic outputs never
echo unsupported input.

The caller must provide trustworthy complete documents, detect duplicate JSON
keys lost during parsing, authenticate execution and bind documents to the
correct repository and revisions. A `static_tool` diagnostic is only a
structural observation from this helper; it does not prove runtime behavior,
run tests or establish broad API compatibility. The helper does not run
Spectral or OpenAPI diff, fetch references, integrate with sandbox execution,
or claim test, drill or load-test evidence.
