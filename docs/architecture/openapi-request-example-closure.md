# Offline OpenAPI request example closure

`compareOpenApiRequestExampleClosure` compares two decoded OpenAPI documents
inside `@ctr/evidence`. It checks whether a retained, named JSON request
example now sends a top-level property forbidden by its own schema.

For each revision, the helper collects the example's own keys absent from
`schema.properties` when `additionalProperties` is explicitly `false`. An
open schema has an empty rejection set. The helper reports each key in the
new set that was absent from the old set. This catches a new example key,
a removed declaration or a schema becoming closed. If the example already
sent an undeclared `legacy` key and gains an undeclared `extra` key with a
null value, only `extra` is reported. Values and nested keys play no role.

## Matching and output

- Match exact path and lowercase HTTP method, ignoring `operationId`.
  Compare each bare `application/json` or concrete media type ending in
  `+json` separately, folding ASCII case. Ambiguous case duplicates,
  parameters and wildcards are unsupported.
- Match exact names under `requestBody.content[mediaType].examples`. Only
  inline object `value` entries participate. Optional string summaries and
  descriptions are ignored. Singular `example`, external examples and entries
  without a value do not participate. Added, removed and renamed examples
  produce no findings.
- Each `rejected-request-example-property` diagnostic contains `path`,
  `method`, lowercase `mediaType`, `exampleName`, `property` and
  `evidenceLevel: 'static_tool'`. Findings follow UTF-16 code unit order
  across those identity fields. Names retain punctuation. The helper omits
  payload values, schemas and descriptive text.

## Supported subset and limits

The helper follows the [request media comparator](openapi-request-media-loss.md)
for OpenAPI 3.0.x and 3.1.x document, path, operation and inline request body
structure. Responses and parameters are bounded and ignored. JSON media with
a schema or named examples require an inline `type: object` schema. Its other
supported fields are optional `properties` (omitted means no declarations),
`required` (unique strings) and boolean `additionalProperties` (omitted means
open). Each declaration must be a plain object. Simple type, annotation,
enum, string and numeric keywords are accepted without validating values.
Nested schemas, schema-valued `additionalProperties`, `patternProperties`,
composition and references in compared structures are unsupported.

Unsupported or ambiguous input on either side yields `inconclusive` with
one fixed code and no partial findings. `complete` covers only this subset.
An empty result cannot establish schema compatibility or runtime behavior.
The existing schema comparators are independent.

Each entire decoded document, including ignored data, is limited to 20,000
visited values, depth 16 from a root at depth zero, 1,000 keys per object or
elements per array and 512 UTF-16 units per key or string. Cycles, non-JSON
values, sparse arrays and excess input throw `invalid or oversized input`.
Each finding requires a distinct key occurrence in the new document.

Callers must supply complete, trusted decoded JSON, detect duplicate keys
during parsing and verify provenance and revisions before using static
evidence. This internal helper performs no I/O or reference resolution.
It leaves package exports, sandbox execution, manifests and UI unchanged.
It provides no evidence of tests, drills or load tests.
