# Offline OpenAPI request string length limits

`compareOpenApiRequestStringLimits` compares two caller-decoded OpenAPI
documents in a deliberately small inline subset. A result marked `complete`
covers only this subset and is not a full compatibility verdict. Unsupported
structures return one fixed `inconclusive` diagnostic and suppress partial
findings. Invalid, cyclic, non-JSON or oversized object graphs throw
`invalid or oversized input`.

## Input assumptions

Documents use OpenAPI 3.0.x or 3.1.x with `paths` and optional object `info`.
Paths use the bounded ASCII form supported by the neighboring OpenAPI evidence
helpers. Path items contain only optional parameter arrays and lowercase HTTP
method operations. Operations contain only optional parameter arrays, optional
object responses, optional string operation IDs (at most 128 characters), and
optional request bodies. Request bodies are inline and contain only optional
string descriptions, optional boolean `required`, and an object `content`.
Each media entry contains only an inline `schema`. That schema is an object
schema with optional `properties` and `required`. String property schemas may
contain `type: string`, `minLength`, `maxLength`, and the unrelated `enum`,
`format`, or `pattern` fields. Other simple scalar property types are ignored
because type comparison belongs to another comparator. References,
compositions, nested object or array properties, unsupported keywords, and
contradictory or invalid bounds make the whole comparison inconclusive.

The caller supplies already decoded values. Duplicate JSON keys lost during
decoding cannot be detected. Inputs are bounded to 20,000 visited values, depth
12, 1,000 keys per object or elements per array, and 512 UTF-16 units per
string or key. Plain JSON objects and dense arrays are expected.

## Comparison and evidence

Operations match by exact path and method; request media types and property
names match exactly and are case-sensitive. On retained matches, an increased
`minLength` and a decreased `maxLength` each produce a diagnostic. An omitted
minimum means zero. An omitted maximum is unbounded and is emitted as `null`
when a finite maximum is introduced, including an explicit maximum of zero.
Widening, added or removed operations, media types, and properties do not
produce findings. Missing media on either revision is skipped. Requiredness,
type, enum and response changes remain with their respective comparators.

Diagnostics are ordered by path, method, media type, property, then minimum
before maximum. They carry fixed codes and `static_tool` as the evidence
ceiling. The helper does not resolve references, fetch external data, execute
tools, authenticate provenance, bind documents to repository revisions, or
claim tests, drills, load tests, CI results, or full API compatibility. It is
internal to `@ctr/evidence`; no shared export or runtime integration is added.
