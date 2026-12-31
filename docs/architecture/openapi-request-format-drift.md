# Offline OpenAPI request string format drift

`compareOpenApiRequestFormatDrift` compares caller decoded OpenAPI documents. It
is a narrow delta helper, not a complete OpenAPI validator or a compatibility
verdict. `complete` covers retained top level inline string properties in
`application/json` request bodies. Unsupported document or schema shapes return
one fixed `inconclusive` diagnostic. No schemas are loaded or resolved.

## Supported subset

Both documents must be OpenAPI `3.1.x` with a plain object `paths` value and
optional plain object `info`. Operations match by literal path and lowercase
HTTP method. Only inline object request schemas and their top level inline
properties participate. A property must have `type: string` on both sides to
be compared. References, compositions, unknown schema keywords and malformed
format declarations make the comparison inconclusive. Response schemas and
other request media types are ignored.

## Comparison and evidence

A retained property changing from no format to a declared format produces
`new-request-string-format`; changing one declaration to another produces
`changed-request-string-format`; removing one produces
`removed-request-string-format`. Each finding includes both declarations, using
`null` for a missing declaration. Formats are OpenAPI annotations whose
enforcement depends on the consumer. Findings therefore identify annotation
drift with `enforcement: consumer-dependent`; they do not claim that a value
fails validation. The helper never runs format validators. Diagnostics are
ordered by path, method, and property and carry `static_tool` evidence with
validator version `1.0.0`.

Inputs are caller decoded and are not mutated. Both complete object graphs,
including ignored response data, are limited to 20,000 visited values, depth 12,
1,000 keys or array elements per collection, and 512 UTF-16 units per string
or key. Cyclic, non JSON, non-finite, sparse-array and oversized inputs throw
`invalid or oversized input`. This bounded offline comparison does not establish
runtime consumer behavior or generalized API compatibility.
