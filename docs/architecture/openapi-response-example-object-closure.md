# Offline OpenAPI response example object closure

`compareOpenApiResponseExampleObjectClosure` is an internal offline sibling
comparator to `compareOpenApiResponseExampleFit` in `@ctr/evidence`. It
compares two caller-decoded JSON OpenAPI documents and reports when a retained
inline named `application/json` example on a retained success (`2xx`) response
starts containing undeclared properties because the inline object schema became
closed (`additionalProperties: false`) or dropped a declared field.

Only property names are retained from inline example objects; example field
values, summaries and descriptions are never retained or emitted.

`complete` means only that supported inline named examples and inline object
schemas were compared within the documented subset; an empty result never
establishes full schema or API compatibility. `inconclusive` emits one fixed
code and suppresses all diagnostics when either document is unsupported,
incomplete, ambiguous, uses unsupported schema keywords, or exceeds the output
diagnostic bound. Invalid, cyclic, non-JSON or oversized graphs throw the fixed
error `invalid or oversized input`.

## Supported subset and input assumptions

The document coordinates follow `openapi-response-example-fit`:

- Document root: plain object with `openapi` (`3.0.x` or `3.1.x`), `paths` and
  optional plain object `info`.
- Path keys begin with `/` and contain only ASCII letters, digits and
  `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
  eight lowercase HTTP method keys. Operations contain only optional array
  `parameters`, optional string `operationId` (at most 128 characters) and
  required plain object `responses`.
- Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
  `default`, range declarations (`2XX`), `$ref`, extensions and malformed status
  keys are `inconclusive`. Only `2xx` success responses are inspected for
  `application/json` content and examples.
- Response `content` keys must be bare concrete media type tokens
  (`type/subtype`) without parameters or wildcards. Duplicate spellings differing
  only by case are `inconclusive`. `application/json` is matched
  case-insensitively.
- The `application/json` `schema` must be an inline plain object with only
  `type`, `properties`, optional unique string array `required`, and optional
  boolean `additionalProperties`. `type` must be `'object'` and `properties`
  must be a plain object.
- Compositions (`oneOf`, `anyOf`, `allOf`, `not`), `patternProperties`,
  `unevaluatedProperties` and `$ref` on the object schema or any property schema
  are `inconclusive`. Non-boolean `additionalProperties` (for example a
  subschema or string) is `inconclusive`.
- Named entries under `examples` with `$ref` or `externalValue` are treated as
  unavailable and skipped without resolving URLs or references. Inline example
  entries may contain only optional string `summary`, optional string
  `description`, and optional plain object `value`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, success responses match by exact
`2xx` status string, media type matches `application/json` case-insensitively,
and examples match by exact example name.

`additionalProperties: false` is treated as closed. Absent
`additionalProperties` and `additionalProperties: true` are both treated as
open. For each retained example where `after` is closed, every property present
in the `after` example that is not declared in `after.properties` is reported
unless it was already forbidden in `before` (that is, `before` was closed, the
`before` example contained that property, and `before.properties` did not
declare it).

This covers:

- `additionalProperties` changing from absent or `true` to `false` while a
  retained example has an undeclared member
- a closed schema dropping a declared field still present in a retained example
- a new undeclared property being added to a retained example under a closed
  schema

Unchanged stale extras, open schemas dropping a declared field, and
simultaneous renames in both schema and example produce no diagnostic.

Each finding contains:

- `code`: `'forbidden-response-example-property'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit `2xx` status string
- `mediaType`: `'application/json'`
- `exampleName`: exact retained example name
- `property`: exact top-level property name
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on `path`, `method`, `status`,
`exampleName` and `property`. Inputs are not mutated.

This helper performs no parsing, I/O or provenance verification itself; it
assumes the caller supplies trustworthy decoded documents that already meet
repository provenance requirements before treating findings as `static_tool`
evidence. The evidence ceiling is `static_tool` and never implies that runtime
or client tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to:

- 20,000 visited values
- depth 16
- 1,000 keys per object or elements per array
- 512 UTF-16 code units per string or key
- 128 UTF-16 code units per `operationId`
- 1,000 diagnostics maximum (exceeding this bound returns `inconclusive`)

Plain JSON objects and dense arrays are expected. There is no URL or `$ref`
resolution, no general JSON Schema validation, no network access, no change to
request validation or published schema rules, and no integration with shared
package exports, manifests, execution, UI or policy.
