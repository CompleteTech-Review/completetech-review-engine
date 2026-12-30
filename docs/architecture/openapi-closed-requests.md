# Offline OpenAPI closed request object delta

`compareOpenApiClosedRequests` compares caller-decoded OpenAPI documents to
detect inline JSON request object schemas that stop accepting extra keys. It is
an internal, narrow comparator, not a complete OpenAPI validator or a
compatibility verdict. `complete` covers only the documented subset; an empty
result does not establish API compatibility. `inconclusive` emits one fixed
code and suppresses change diagnostics when a supported document shape cannot
be interpreted. Invalid, cyclic, non-JSON or oversized graphs throw the fixed
error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Paths use the bounded ASCII path form `/[A-Za-z0-9_./{}~-]*`.
Path items contain only optional parameter arrays and the eight lowercase HTTP
method keys. Operations contain only optional parameter arrays, optional
response objects, optional string operation IDs (at most 128 characters), and
optional request bodies. Operations match by exact path and method.

A request body is an inline object containing only optional string
description, optional boolean `required` and a plain `content` object. A body
participates only when it has an `application/json` media entry with an inline
media object containing `schema` and optional `example`, plain object
`examples`, or plain object `encoding`. Example payloads are bounded but never
echoed in diagnostics or errors. The schema must be an inline object schema
with `type: object`, optional plain object `properties`, optional array
`required` containing unique strings, and optional boolean
`additionalProperties`.

Schema-valued `additionalProperties`, malformed boolean values, references
(`$ref`), composition keywords (`allOf`, `oneOf`, `anyOf`), invalid `required`
entries, and additional schema keywords make the comparison inconclusive. The
comparator performs no external or local schema resolution.

## Comparison semantics

For each operation retained at the same path and method, when both sides have
supported inline `application/json` object schemas:

- Omitted `additionalProperties` (default open object) or explicit
  `additionalProperties: true` becoming `additionalProperties: false` emits
  `request-object-closed` with `path`, `method`, and `evidenceLevel: 'static_tool'`.
- Unchanged closed objects (`false` to `false`), reopening (`false` to `true`
  or omitted), and open-to-open transitions produce no diagnostic.
- Disappearing operations, new operations, unrelated media types, missing
  request bodies, `required`-property changes, and response changes produce no
  diagnostic and remain separate analyses.

Diagnostics have deterministic path and method ordering. Inputs are not
mutated. The helper is internal to `@ctr/evidence` and is not added to shared
exports.

## Bounds and non-goals

Both entire decoded values, including uninterpreted properties, example
payloads and unsupported data, are bounded to 20,000 visited values, depth 12,
1,000 keys per object or elements per array, and 512 UTF-16 units per string or
key. Plain JSON objects and dense arrays are expected. Error and diagnostic
outputs never echo unsupported input or example payloads.

The caller must provide trustworthy complete documents, detect duplicate JSON
keys lost during parsing, authenticate execution and bind documents to the
correct repository and revisions. A `static_tool` diagnostic is only a
structural observation from this helper; it does not prove runtime behavior,
run tests or establish broad API compatibility. The helper does not run
Spectral or OpenAPI diff, fetch references, integrate with sandbox execution,
or claim test, drill or load-test evidence.
