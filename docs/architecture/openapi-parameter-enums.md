# Offline OpenAPI parameter enum narrowing

`compareOpenApiParameterEnums` is a sibling comparator to
`compareOpenApiOperations` and `compareOpenApiSuccessResponses` in
`@ctr/evidence`. It compares two caller-decoded JSON values and reports string
enum values removed from existing parameters on operations retained in both
documents. It is a narrow offline component interpretation of issue #509, not a
complete OpenAPI validator or a compatibility verdict.

`complete` means only that supported inline string enum sets were compared
across retained parameters on matched `(path, method)` pairs within the
documented subset; an empty result never establishes API compatibility.
`inconclusive` emits a fixed code and suppresses all narrowing diagnostics when
either document is unsupported, incomplete, ambiguous or contains an unknown
schema on a retained parameter. Invalid, cyclic, non-JSON or oversized graphs
throw the fixed error `invalid or oversized input`.

## Supported subset

The supported document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional
plain object `info`. Path keys begin with `/` and contain only ASCII letters,
digits, `_ . / { } ~ -`. Path items contain only optional array `parameters` and
the eight lowercase OpenAPI method keys (`get`, `put`, `post`, `delete`,
`options`, `head`, `patch`, `trace`). Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters) and
optional plain object `responses`. Request bodies, references, extensions and
other fields at the supported levels make the comparison `inconclusive`.

Parameters are inline plain objects containing only `name`, `in`, optional
boolean `required` and optional plain object `schema`; locations are `query`,
`header`, `path` or `cookie`. Names match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`.
Path parameters require `required: true`. Duplicate `(name, location)` pairs in
a single list are `inconclusive`. Operation parameters replace inherited
path-level parameters with the same name and location. Duplicate detection,
overrides and matching ignore case for header names only; `query`, `path` and
`cookie` names are case-sensitive. Reserved headers (`Accept`, `Content-Type`,
`Authorization`) are ignored regardless of case at both levels, while same-name
parameters in other locations are still compared.

## Enum extraction and comparison semantics

A supported parameter schema is an inline plain object containing only `type`
and `enum`, where `type` is `'string'` and `enum` is a non-empty array of unique
strings. Missing schemas, `$ref`, duplicate enum values, composition forms
(`oneOf`, `anyOf`, `allOf`, `not`), non-string enum entries, empty enums,
missing `type: 'string'` and additional schema keywords such as `nullable` are
treated as unknown. If a retained parameter has an unknown schema on either
side, the comparison returns `inconclusive` rather than reporting an unchanged
set.

Operations match by exact `(path, method)` pair, never `operationId`. Removed
operations, newly added operations, dropped parameters and newly added
parameters (including newly required parameters) produce no diagnostics here so
this helper stays separate from `compareOpenApiOperations`. On each retained
parameter with supported inline string enums on both sides, any value present in
the first document and absent from the second produces:

- `code`: `'narrowed-parameter-enum'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in }` using the effective spelling from the new document
- `removedValues`: sorted unique array of removed string values
- `evidenceLevel`: `'static_tool'`

Reordered and expanded enum sets produce no diagnostics. Findings and
`removedValues` are emitted in deterministic code-unit order by path, method,
parameter identity and value. Inputs are not mutated. The validator version
belongs to this helper, not to either input document.

## Bounds and non-goals

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Error and
diagnostic outputs never echo unsupported data.

There is no network access, external reference resolution or generated client
change. The caller must supply trustworthy, complete decoded documents, detect
any duplicate JSON keys lost during parsing, authenticate execution and bind
both documents to the correct repository and revisions. This helper does not
run Spectral or OpenAPI diff and does not integrate with the sandbox, manifest,
shared exports, CI, UI or live systems.
