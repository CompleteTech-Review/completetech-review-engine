# Offline OpenAPI local schema reference adapter

`compareOpenApiLocalSchemaRequestProperties` is a bounded internal adapter in
`@ctr/evidence` that resolves same-document JSON pointers into
`components.schemas` on `application/json` request bodies before delegating to
`compareOpenApiRequestProperties`.

It is not a general JSON Reference resolver, a complete OpenAPI validator, or a
compatibility verdict. `complete` covers only the documented subset; an empty
result does not establish API compatibility. `inconclusive` emits one fixed
code and suppresses change diagnostics when any supported document shape or
reference cannot be resolved safely. Invalid, cyclic, non-JSON, or oversized
input graphs throw the fixed error `invalid or oversized input`.

## Supported subset

In addition to the document shape accepted by
[`compareOpenApiRequestProperties`](openapi-request-properties.md), each
revision may include an optional plain object `components` containing only an
optional plain object `schemas`.

On an `application/json` request body media entry, `schema` may be either an
inline schema object or a reference object containing only `$ref`. A reference
must be a same-document JSON pointer of the form `#/components/schemas/<name>`
where `<name>` is a single reference token referencing an own property of the
same revision's `components.schemas`.

RFC 6901 escaping (`~1` for `/`, `~0` for `~`) and URI fragment
percent-encoding are decoded once without double-unescaping (`~01` decodes to
`~1`). Invalid escapes (such as `~2` or a trailing `~`) and invalid percent
encodings return `inconclusive`.

Each revision is resolved independently against its own `components.schemas`
before `components` is omitted and the resolved documents are passed to
`compareOpenApiRequestProperties`. Chained references (`A -> B -> schema`) are
followed up to 12 hops. Property schemas inside a resolved object schema are
not dereferenced.

Unsupported cases return `{ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] }`:

- reference cycles (self-cycles and multi-step cycles)
- missing targets or inherited prototype keys (such as `toString`)
- reference siblings (any key alongside `$ref`, on the operation or in a chain)
- external document references, relative file paths, non-component pointers, and
  sub-property pointers (such as `#/components/schemas/Body/properties/id`)
- reference chains deeper than 12 hops
- unsupported top-level keys or keys inside `components` other than `schemas`
- expanded request-body graphs exceeding the value budget

## Diagnostics and provenance

When delegation returns `complete`, each diagnostic from
`compareOpenApiRequestProperties` preserves its `code`
(`new-required-request-property`), `path`, `method`, `property`, and
`evidenceLevel` (`static_tool`). When the operation's `application/json` request
body schema on either side was supplied as a `$ref`, the adapter attaches the
original pointer string written on that operation:

- `beforeRef` when the `before` revision used a `$ref`
- `afterRef` when the `after` revision used a `$ref`

For chained references, the attached pointer is the original pointer from the
operation, not the final target pointer. Equivalent inline and referenced shapes
produce no diagnostic. Original inputs are never mutated and no document is ever
fetched.

## Bounds and evidence ceiling

Both entire caller-decoded inputs are bounded before resolution using the same
limits as `compareOpenApiRequestProperties`:

- at most 20,000 visited values
- maximum nesting depth of 12
- at most 1,000 keys per object or elements per array
- at most 512 UTF-16 code units per string or object key
- plain JSON objects and dense arrays only; JavaScript object cycles are rejected
- at most 12 reference hops per chain
- at most 20,000 total expanded values across resolved request-body schemas per
  revision (exceeding this returns `inconclusive`)

A `static_tool` diagnostic from this helper is a structural observation on
caller-supplied OpenAPI documents only. It does not claim that Spectral,
OpenAPI diff, sandbox execution, tests, drills, or load tests ran (Spec §6A).
Full Tier 0 tool-pack execution and sandbox integration remain outside this
offline adapter. The helper is internal to `@ctr/evidence` and is not added to
shared exports.
