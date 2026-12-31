# OpenAPI path shadowing

`compareOpenApiPathShadowing(before, after)` compares two caller-decoded
OpenAPI documents offline. The OpenAPI [Paths Object](https://spec.openapis.org/oas/v3.1.0.html#paths-object)
gives a concrete path precedence over a matching template. This helper describes
that overlap at the specification level. It cannot predict a deployed router's
choice of handler, fallback behavior or HTTP status.

## What a diagnostic means

Suppose `/pets/{id}` declares GET and DELETE in both revisions. Adding
`/pets/me` with GET produces two `path-shadowed` diagnostics. The literal key
itself is the concrete witness for each operation.

| templatePath | literalPath | method   | literalMethod |
| ------------ | ----------- | -------- | ------------- |
| `/pets/{id}` | `/pets/me`  | `get`    | `present`     |
| `/pets/{id}` | `/pets/me`  | `delete` | `missing`     |

Only explicit methods count. An empty literal path item has every method
missing. Adding a method to a pre-existing literal creates no new shadow.
The template key and method must exist in both inventories. A renamed template,
a removed method or a newly introduced template falls outside this comparison.
Operation IDs play no role. See the [operation delta](openapi-operation-delta.md)
for removals.

Diagnostics use code-unit order by `literalPath`, then the fixed method order
`get`, `put`, `post`, `delete`, `options`, `head`, `patch`, `trace`. Each
has `evidenceLevel: 'static_tool'` as its ceiling. `validatorVersion` identifies
the helper. A `complete` result covers only this subset, even when empty.

## Matching and uncertainty

Paths start with `/`. Case, segment count and a single trailing slash are
significant. Literal segments use ASCII letters, digits and `._~-`. Each
`{name}` occupies a full segment and matches exactly one nonempty segment.
Names use the [operation delta](openapi-operation-delta.md) parameter grammar
and must be unique within a path. The root `/` cannot fill a parameter.
Mixed segments, interior empty segments, dot segments, percent escapes,
queries, fragments and other encodings are unsupported. No URL normalization
or decoding takes place.

If two templates in either document could match a common concrete path,
the entire comparison is `inconclusive`, even for different methods. This
includes equivalent templates with different names and crossing templates
such as `/pets/{id}` and `/{group}/me`. A conflicting literal at any position
makes the templates disjoint. Unsupported syntax, unresolved path item or
parameter references, and malformed inventories also produce just
`{ code: 'inconclusive' }`, suppressing all partial findings.

## Input and evidence boundaries

The document, path item, inline parameter and operation fields follow the
[operation delta subset](openapi-operation-delta.md) for OpenAPI 3.0.x and
3.1.x. The comparison uses path keys alone for matching. It does not check
placeholder declarations, validate values against schemas or interpret
`info`, `responses` or schema contents. A witness shows a structural match
only. Both documents must be complete for this subset.

Each document, including ignored data, allows 20,000 visited values, depth 12
(root at zero), 1,000 entries per object or dense array and 512 UTF-16 code
units per key or string. Cyclic, non-JSON or oversized inputs throw
`invalid or oversized input`. Inputs are never mutated. At most one template
matches each new literal, bounding output to eight diagnostics per literal.

This internal APIShield helper supports #509. Callers must ensure trustworthy
decoding, detect duplicate keys, bind inputs to revisions and independently
verify provenance. It performs no fetching, reference resolution, Spectral
or OpenAPI diff execution. It has no shared package export, sandbox, CI,
manifest or UI integration and supplies no evidence of live tests, drills
or load tests.
