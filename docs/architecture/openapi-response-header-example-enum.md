# Offline OpenAPI response header example enum check

`compareOpenApiResponseHeaderExampleEnum` is an internal offline comparator in
`@ctr/evidence` following the conventions of
`compareOpenApiResponseHeaderCaseFold` and `compareOpenApiResponseExampleFit`.
It compares two caller-decoded OpenAPI `3.0.x` or `3.1.x` documents and reports
when a retained scalar response header example (`example` or named inline
`examples`) was valid before an edit and becomes inconsistent with the header
schema's declared scalar `enum` after the edit.

`complete` covers only retained inline header examples checked against declared
scalar header `enum` schemas within the documented subset; an empty result never
establishes full OpenAPI conformance or API compatibility. `inconclusive` emits
one fixed code and suppresses all diagnostics when either document is
unsupported, incomplete, ambiguous, uses content-based header serialization, or
contains unresolved references. Invalid, cyclic, non-JSON, or oversized inputs
throw `invalid or oversized input`.

## Input contract and supported subset

- **Document root**: Plain JSON object with `openapi` (`3.0.x` or `3.1.x`),
  plain object `paths`, and optional plain object `info`. Extra root keys such
  as `components`, `servers`, `webhooks`, `$ref`, or extensions yield
  `inconclusive`.
- **Paths and operations**: Path keys match `^\/[A-Za-z0-9_./{}~-]*$`. Path
  items contain only optional array `parameters` and the eight lowercase HTTP
  methods (`get`, `put`, `post`, `delete`, `options`, `head`, `patch`,
  `trace`). Operations contain only optional array `parameters`, optional
  string `operationId` (at most 128 characters), and required plain object
  `responses`.
- **Responses**: Keys must be explicit three-digit HTTP status codes matching
  `^[1-5][0-9]{2}$`. `default`, status ranges (such as `2XX`), `$ref`,
  extensions, and malformed status keys yield `inconclusive`. Inline response
  objects allow only optional string `description` and optional plain objects
  `content`, `headers`, and `links`.
- **Headers**: Header names must match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`
  and are folded to lowercase ASCII for matching. Duplicate case-insensitive
  header names within the same response yield `inconclusive`. Inline Header
  Objects allow only `description`, `required`, `deprecated`,
  `allowEmptyValue`, `style` (`'simple'` when present), `explode`,
  `allowReserved`, `schema`, `example`, `examples`, and `content`.
- **Unsupported serialization and exclusivity**: Any header declaring `content`
  (content-based serialization) or declaring both `example` and `examples`
  yields `inconclusive`.
- **Header schemas**: Schema composition (`oneOf`, `anyOf`, `allOf`, `not`) and
  `$ref` / `$dynamicRef` yield `inconclusive`. When `enum` is present, the
  schema must be an inline plain object containing only `type` (one of
  `string`, `integer`, `number`, `boolean`, `null`) and a non-empty array
  `enum` of unique scalars matching that type. Plain scalar schemas containing
  only `{ type }` are recognized as typed without enum restrictions. Other
  non-enum schemas without references or composition are ignored unless a
  retained header transitions to an `enum` schema with an inconsistent example,
  in which case prior validity cannot be proven and the result is
  `inconclusive`.
- **Header examples**: Singular `example` and named inline `examples` entries
  are supported. Named `examples` keys must match `^[A-Za-z0-9_.-]{1,128}$`.
  Each named entry must be an inline plain object with only optional string
  `summary`, optional string `description`, and optional `value`. Named entries
  containing `$ref` or `externalValue` yield `inconclusive` without resolving
  references or issuing HTTP calls. Absent examples, empty `examples` maps, and
  entries without `value` produce no diagnostics.

## Comparison semantics

Operations match by exact `(path, method)`, responses match by exact explicit
three-digit status code, headers match by ASCII lowercase name (so case-only
header renames stay matched), and examples match by singular `example` or exact
named `examples` key. Removed, added, or renamed operations, statuses, headers,
or examples produce no diagnostic.

For each retained example where the `after` header schema declares a scalar
`enum`:

1. Membership is evaluated using type-sensitive scalar equality (`0` vs `'0'`,
   `false` vs `'false'`, `null` vs `'null'`, integer vs non-integer numbers,
   and `-0` normalized to `0`).
2. If the `after` example conforms to the updated `enum` (including when an
   example edit restores compatibility), no diagnostic is emitted.
3. If the `after` example violates the updated `enum`, it is reported only when
   the `before` example was valid against the `before` header schema.
   Preexisting mismatches are not reported.

Each finding reports only safe location fields and never copies header values,
enum values, summaries, or descriptions:

- `code`: `'invalid-response-header-example-enum'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit HTTP status string
- `header`: normalized lowercase header name
- `exampleLocation`: `'example'` or `'examples'`
- `exampleName`: exact safe example key (present only when
  `exampleLocation === 'examples'`)
- `evidenceLevel`: `'static_tool'`

Diagnostics are sorted deterministically by `path`, `method`, `status`,
`header`, `exampleLocation`, and `exampleName`. Inputs are not mutated.

## Bounds, provenance, and limitations

Both inputs (including ignored sections) are bounded to 20,000 visited values,
depth 16, 1,000 keys per object or elements per array, and 512 UTF-16 code
units per string or key. Plain JSON objects and dense arrays are required.

This helper performs no parsing, I/O, network requests, `$ref` resolution, or
sandbox execution, and does not alter package exports, manifests, or runtime
wiring. Callers must supply complete, trustworthy decoded documents, detect
duplicate JSON keys lost during parsing, and satisfy repository provenance
requirements before attributing findings at the `static_tool` ceiling. Evidence
never exceeds `static_tool` and never implies runtime, live server, or client
tests ran.
