# Offline OpenAPI response example dependencies

`compareOpenApiResponseExampleDependencies` compares caller-decoded OpenAPI 3.0
or 3.1 documents. It finds retained named inline `application/json` examples in
retained success responses whose unchanged object was valid before and now
violates a newly declared `dependentRequired` dependency on the response's
top-level object schema.

Examples match by exact name within the same operation and response status. The
example object must be unchanged; a renamed, removed, or edited example is not
compared. Presence uses own-property membership, so `false`, `0`, and `null`
count as present values. The old example must satisfy both the old ordinary
`required` list and old `dependentRequired` declarations. Findings identify the
trigger and missing companion separately, making conditional requirements
distinct from ordinary required properties. Existing dependency violations do
not produce new findings.

## Supported subset

The document has `openapi` (`3.1.x`), optional plain object `info`,
and plain object `paths`. Paths start with `/` and use only ASCII letters,
digits, `_ . / { } ~ -`. Path items have only optional array `parameters` and
the eight lowercase HTTP method keys. Operations have only optional array
`parameters`, optional string `operationId` up to 128 characters, and plain
object `responses`. Status keys are exact three-digit HTTP codes; `default`,
ranges, extensions, references, and malformed keys are inconclusive. Response
content media keys are concrete `type/subtype` tokens without parameters or
wildcards; case-insensitive duplicate spellings are inconclusive. Only exact
`2xx` responses and `application/json` media are examined. A media entry has an
inline object schema with `type: 'object'`, optional plain-object
`properties`, optional unique string-array `required`, optional
`dependentRequired` object mapping string triggers to unique string arrays, and
optional boolean `additionalProperties`. Dependency names need not appear in
`properties`, as JSON Schema permits dependencies on undeclared names.

Both decoded documents, including ignored sections, are limited to 20,000
visited values, depth 16, 1,000 object keys or array elements, and 512 UTF-16
units per string or key. Objects must be plain JSON objects and arrays dense.

References (`$ref`) and schema compositions (`oneOf`, `anyOf`, `allOf`, `not`)
anywhere inside the response object schema are outside the subset and make the
comparison inconclusive. Malformed dependency maps or lists, unsupported
document shapes, and ambiguous inputs also return one fixed inconclusive
diagnostic. External examples and example references are skipped without
resolution. Malformed, cyclic, non-JSON, or oversized graphs throw
`invalid or oversized input`.

## Diagnostics and limits

The diagnostic code is `missing-dependent-required-response-property`. Each
finding carries path, method, exact status, media type, example name, trigger,
missing property, and `evidenceLevel: 'static_tool'`. Diagnostics are ordered
deterministically by path, method, status, example name, trigger, and property.
The evidence level is a ceiling: the helper performs no parsing, I/O,
provenance verification, network access, or runtime validation. It does not
validate request bodies or perform generic JSON Schema validation. A complete
empty result establishes only that no new violations were found in this
supported subset.
