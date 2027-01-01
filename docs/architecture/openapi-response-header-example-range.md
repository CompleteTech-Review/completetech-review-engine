# Offline OpenAPI response header example range

`compareOpenApiResponseHeaderExampleRange` is an internal offline comparator in
`@ctr/evidence`. It compares two caller-decoded OpenAPI `3.1.x` documents and
reports when a retained explicit numeric response header example transitions
from satisfying to violating a supported scalar numeric schema range on a
retained operation and explicit status code.

The comparator performs no parsing, I/O, network access, Spectral execution or
sandbox integration, and is not re-exported from `@ctr/evidence`'s public entry
point.

`complete` means only that supported scalar numeric header schemas and inline
numeric examples were compared within this subset; an empty result does not
establish OpenAPI conformance or API compatibility. Unsupported, ambiguous or
incomplete documents return one fixed `inconclusive` diagnostic. Cyclic,
non-JSON or oversized inputs throw `invalid or oversized input`.

## Supported dialect and subset

The first version is restricted to OpenAPI `3.1.x` (`/^3\.1\.\d+$/`). Other
OpenAPI versions, including `3.0.x`, return `inconclusive`.

Documents must be plain objects containing only `openapi`, `paths` and optional
plain object `info`. Path keys match `^\/[A-Za-z0-9_./{}~-]*$`. Path items
contain only optional array `parameters` and the eight lowercase HTTP method
keys. Operations contain only optional array `parameters`, optional string
`operationId` (at most 128 characters) and required plain object `responses`.

Response keys must be explicit three-digit HTTP status codes matching
`^[1-5][0-9]{2}$`. `default`, status ranges (such as `2XX`), `$ref`, extensions
and malformed declarations return `inconclusive`. Inline response objects
allow only `description`, `content`, `headers` and `links`.

Header names must match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$` and are folded to
ASCII lowercase, matching `compareOpenApiResponseHeaders`. Duplicate folded
header names within the same response return `inconclusive`.

Inline Header Objects allow only `description`, `required`, `deprecated`,
`allowEmptyValue`, `style`, `explode`, `allowReserved`, `schema`, `example`,
`examples` and `content`. Any header declaring `content` (content encoding)
returns `inconclusive`.

## Supported schemas and examples

Header `schema` objects without `$ref` or composition/conditional keywords
(`allOf`, `anyOf`, `oneOf`, `not`, `if`, `then`, `else`, `dependentSchemas`)
and with `type: 'number'` or `type: 'integer'` may declare finite numeric
`minimum`, `maximum`, `exclusiveMinimum` and `exclusiveMaximum` (with no extra
keywords). Inclusive and exclusive bounds on the same side combine by choosing
the stricter endpoint; equal endpoints are exclusive. Contradictory ranges and
empty integer domains (within safe integer arithmetic) return `inconclusive`.
Non-numeric schemas without bound keywords are ignored; changing between a
numeric and non-numeric schema on a retained header returns `inconclusive`.

Explicit examples are read from `header.example` and inline entries of
`header.examples` (entries with `$ref` or `externalValue` are skipped without
resolution). Only finite JSON numbers participate; quoted numeric strings and
other non-numeric values are never coerced or converted.

## Comparison semantics and diagnostics

Operations match by exact `(path, method)`, responses by exact status code, and
headers by lowercase ASCII folded name. When a retained header's numeric range
changes between `before` and `after`, each retained numeric example is checked:

- A finding is emitted only when the example satisfied `before`'s bounds and
  violates `after`'s bounds.
- Equality satisfies inclusive bounds and violates exclusive bounds.
- Simultaneous example corrections, old violations already failing `before`,
  unchanged ranges, case-only header renames and non-retained operations,
  statuses or examples produce no false transition findings.

Each finding contains:

- `code`: `'response-header-example-out-of-range'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit status string
- `header`: normalized lowercase header name
- `exampleSource`: `'example'` or `'examples'`
- `exampleName`: exact example key when `exampleSource` is `'examples'`
- `bound`: `'minimum'` or `'maximum'`
- `evidenceLevel`: `'static_tool'`

Findings omit example values, bound numbers, summaries and descriptions. Output
is deterministically sorted by path, method, status, header, example source,
example name and bound. Inputs are not mutated.

## Bounds and limits

Both inputs, including ignored fields, are bounded to 20,000 visited values,
depth 12, 1,000 keys per object or elements per array, and 512 UTF-16 units per
string or key. Plain JSON objects and dense arrays are expected. The caller is
responsible for trustworthy decoding, duplicate JSON key detection, provenance
and binding documents to intended revisions. Evidence is capped at
`static_tool`.
