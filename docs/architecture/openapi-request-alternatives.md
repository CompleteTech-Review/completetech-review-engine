# Offline OpenAPI request alternatives

`compareOpenApiRequestAlternatives` compares two caller-decoded JSON values. It
reports component schema references removed from a supported inline
`application/json` request schema on an operation retained at the same path and
method. This is a narrow internal structural comparison, not an OpenAPI
validator or a compatibility verdict. `complete` covers only the documented
subset; an empty result does not establish API compatibility. `inconclusive`
emits one fixed code and suppresses all findings when either document is
unsupported or ambiguous. Invalid, cyclic, non-JSON or oversized graphs throw
the fixed error `invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x`, a plain object `paths`, optional plain object
`info`, and optional `components.schemas`. When present, `components` may
contain only `schemas`, whose values must be plain objects when referenced.
Paths and operations use ASCII path keys beginning with `/`, the eight
lowercase HTTP method keys, optional path and operation parameter arrays,
optional operation IDs and optional response objects. An operation may have an
inline request body with optional string `description`, optional boolean
`required`, and a plain object `content`. Request body references and
unsupported fields are inconclusive; references are never resolved.

Only the exact `application/json` media key is inspected. Its optional `schema`
must be a plain object. A schema is compared when its sole field is `oneOf` and
its array contains one or more branches. Every branch must be an object whose
sole field is a local reference matching
`#/components/schemas/{name}`; names use ASCII letters, digits, period,
underscore and hyphen. Each named component must exist as a plain object in the
same document. Duplicate references, remote or malformed references,
discriminator mappings, and schemas mixing `oneOf` with other inline fields
make the comparison inconclusive. Other media types and JSON schemas without
`oneOf` do not produce findings.

## Comparison semantics

Operations match by exact path and method, never by `operationId`. For a
retained operation with supported `application/json` alternatives on both
sides, each component reference in the first document and absent from the
second produces a `removed-request-alternative` diagnostic with path, lowercase
method, component name in `schema`, and `static_tool` evidence level. Reordering
and additions do not produce findings; replacements report the old references
that disappeared. Removed operations and request body or alternatives presence
changes are skipped. Findings are ordered by path, method and component name.
Inputs are not modified. The helper describes structural differences only; it
does not infer accepted payload sets.

## Bounds and non-goals

Both entire decoded values, including uninterpreted content, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. Diagnostics do not include schemas or request data.

The caller supplies complete decoded documents, detects duplicate JSON keys
lost during parsing, authenticates execution and binds documents to the correct
repository and revisions. This helper does not resolve references, fetch
network resources, parse source documents, or establish live API behavior.
