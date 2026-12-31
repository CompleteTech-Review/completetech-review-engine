# Offline OpenAPI 3.1 request propertyNames restrictions

`compareOpenApiRequestPropertyNames` compares two caller-decoded OpenAPI 3.1
documents in a deliberately small inline subset. A result marked `complete`
covers only this subset and is not a full compatibility verdict. Unsupported
structures return one fixed `inconclusive` diagnostic and suppress partial
findings. Invalid, cyclic, non-JSON or oversized object graphs throw
`invalid or oversized input`.

## Input assumptions

Documents use OpenAPI 3.1.x with `paths` and optional object `info`.
Incompatible dialects such as OpenAPI 3.0.x return `inconclusive`. Paths use
the bounded ASCII form supported by the neighboring OpenAPI evidence helpers.
Path items contain only optional parameter arrays and lowercase HTTP method
operations. Operations contain only optional parameter arrays, optional object
responses, optional string operation IDs (at most 128 characters), and optional
request bodies. Request bodies are inline and contain only optional string
descriptions, optional boolean `required`, and an object `content`. Each
`application/json` media entry contains only an inline `schema`.

The schema must be an otherwise unrestricted object map with `type: 'object'`,
optional `additionalProperties: true`, and optional `propertyNames`. An absent
`propertyNames` constraint represents an open key domain. When present,
`propertyNames` may contain only an optional `type: 'string'` and a non-empty
`enum` array of unique strings. Duplicate enum entries, empty enums, references
(`$ref`), compositions (`allOf`, `anyOf`, `oneOf`, `not`), `properties`,
`additionalProperties: false`, examples, and other unsupported keywords make
the whole comparison inconclusive.

The caller supplies already decoded values. Duplicate JSON keys lost during
decoding cannot be detected. Inputs are bounded to 20,000 visited values, depth
12, 1,000 keys per object or elements per array, and 512 UTF-16 units per
string or key. Plain JSON objects and dense arrays are expected.

## Comparison and evidence

Operations match by exact path and method; request media matching checks exact
`application/json`. Absent request bodies or absent `application/json` media on
either revision are skipped without diagnostics. On retained matches:

- An open key domain becoming a finite `propertyNames` string enum emits
  `restricted-property-names` with sorted `allowedNames`.
- A finite `propertyNames` string enum losing one or more permitted names emits
  `removed-property-names` with sorted `removedNames`.
- Reordered enum values, widening to a superset, and widening to an open map do
  not emit diagnostics.

Diagnostics are ordered by path then method, carry fixed codes, exclude
examples and raw documents, and attribute findings to `static_tool`. The helper
does not resolve references, fetch external data, execute tools, authenticate
provenance, bind documents to repository revisions, or claim tests, drills,
load tests, CI results, or full API compatibility. It is internal to
`@ctr/evidence`; no shared export or runtime integration is added.
