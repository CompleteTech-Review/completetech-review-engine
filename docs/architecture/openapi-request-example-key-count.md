# Offline OpenAPI request example key count

`compareOpenApiRequestExampleKeyCount` is an internal offline comparator in
`@ctr/evidence`. It compares two caller-decoded JSON OpenAPI documents and
reports when a retained inline named `application/json` request object example
newly falls outside explicit `minProperties` or `maxProperties` bounds.

It counts only top-level own enumerable member names (`Object.keys(value).length`),
including keys whose value is `null`. Nested objects count as one key at the top
level and are not descended into for key counting. Only the integer count is
retained; example bodies, summaries, descriptions and member names are never
emitted in diagnostics.

This check is intentionally separate from required-name (`required`),
closed-object (`additionalProperties`), and array cardinality (`minItems` /
`maxItems`) checks. Those keywords may be present in the schema or example
payload without producing key-count findings.

`complete` means only that supported inline named request examples and explicit
object key-count bounds were compared within the documented subset; an empty
result never establishes full schema or API compatibility. `inconclusive` emits
one fixed code and suppresses all diagnostics when either document is
unsupported, incomplete, ambiguous, uses composition or `$ref`, or declares
contradictory bounds (`minProperties > maxProperties`). Invalid, cyclic,
non-JSON or oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys. Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters), optional
plain object `responses` and optional plain object `requestBody`.

Request bodies contain only optional string `description`, optional boolean
`required` and required plain object `content`. `content` keys must be bare
concrete media type tokens (`type/subtype`) without parameters or wildcards, and
duplicate spellings differing only by case are `inconclusive`.
`application/json` is matched case-insensitively. Its `schema` must be an
inline plain object with `type: 'object'`, optional plain object `properties`,
optional unique string array `required`, optional boolean
`additionalProperties`, optional non-negative safe integer `minProperties` and
optional non-negative safe integer `maxProperties`. Composition keywords
(`oneOf`, `anyOf`, `allOf`, `not`), `$ref` and contradictory bounds
(`minProperties > maxProperties`) are `inconclusive`.

Named entries under `examples` with `$ref` or `externalValue` are treated as
unavailable and skipped without resolving URLs or references. Inline example
entries may contain only optional string `summary`, optional string
`description` and optional plain object `value`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, media type matches
`application/json` case-insensitively, and examples match by exact example
name. Exact boundaries (`keyCount === minProperties` and
`keyCount === maxProperties`) pass. A preexisting violation in the same
direction (`beforeViolation === afterViolation`) produces no diagnostic; a
preexisting violation that flips to the opposite direction is reported.
Simultaneously repaired examples produce no diagnostic.

Each finding contains:

- `code`: `'out-of-range-request-example-key-count'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `mediaType`: `'application/json'`
- `exampleName`: exact retained example name
- `direction`: `'below-min' | 'above-max'`
- `keyCount`: integer count of top-level own member names
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method and example
name. Inputs are not mutated.

This helper performs no parsing, I/O or provenance verification itself; it
assumes the caller supplies trustworthy decoded documents that already meet
repository provenance requirements before treating findings as `static_tool`
evidence. The evidence ceiling is `static_tool` and never implies that runtime
or client tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to
20,000 visited values, depth 16, 1,000 keys per object or elements per array and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected.

There is no URL or `$ref` resolution, no general JSON Schema validation, no
network access and no integration with package exports, manifests, execution, UI
or policy.
