# Offline OpenAPI response string bounds

`compareOpenApiResponseStringBounds` compares two caller-decoded JSON values. It
is a narrow internal comparator, not a complete OpenAPI validator or a
compatibility verdict. `complete` means only that this documented subset was
compared; an empty result never establishes API compatibility. If either
supported document shape is incomplete, unsupported or ambiguous, the comparator
returns one fixed `inconclusive` diagnostic and suppresses all findings. Invalid,
cyclic, non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported schema subset

Documents, paths, operations, responses and media types use the same bounded
subset as [the response media delta](openapi-response-media-delta.md): OpenAPI
3.0.x/3.1.x, exact paths and lowercase methods, explicit three-digit statuses,
and concrete media types. Only `application/json` and concrete media subtypes
ending in `+json` are compared; other media types are ignored. Properties
directly listed in a JSON media schema's `properties` object are compared. The
containing schema may be an object schema;
property schemas may be primitive string, integer, number or boolean schemas.
For string properties, only explicit non-negative safe integer `minLength` and
`maxLength` are read. `description` is accepted and ignored. References,
composition, arrays, nested properties, other schema keywords and malformed
ranges are unsupported and make the entire comparison inconclusive. Schema
bounds on the response object itself are not compared. There is no reference
resolution or external fetching.

## Comparison semantics

Operations match by exact path and method, successful responses by explicit 2xx
status, media types case-insensitively, and properties by exact name. On a
retained operation, status, media type and string property, a lower or removed
explicit `minLength` weakens the earlier minimum guarantee. A higher or removed
explicit `maxLength` weakens the earlier maximum guarantee. A bound added where
none existed, equal bounds and tighter bounds produce no finding. Removed
operations, statuses, media types and properties are skipped to avoid duplicating
their removal findings. A single diagnostic identifies the weakened bound fields
for each property. Output order is deterministic by path, method, status, media
type and property. Findings contain no schema examples and use `static_tool` as
the evidence ceiling.

Both entire decoded values, including uninterpreted content, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array, and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. The caller must provide trustworthy complete documents, detect
duplicate JSON keys lost during parsing, authenticate execution and bind
documents to the correct repository and revisions. This helper does not run
Spectral or OpenAPI diff, resolve references, modify sandbox execution or claim
CI behavior. No tests, drills or load tests are implied.
