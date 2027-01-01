# Offline OpenAPI multipart part media loss

`compareOpenApiMultipartPartMediaLoss` compares two caller-decoded OpenAPI
documents to detect loss of an individual accepted media type alternative on a
retained `multipart/form-data` property whose `encoding` entry and explicit
`contentType` list remain present on both sides. It is an internal, narrow
static comparator in `@ctr/evidence`, not a full OpenAPI validator or an API
compatibility verdict. `complete` covers only this subset; an empty diagnostic
list does not establish compatibility or imply that removing an `encoding` or
`contentType` declaration is safe.

## Input contract

Both inputs must be caller-decoded plain JSON object graphs using OpenAPI
`3.0.x` or `3.1.x` with a plain `paths` object and optional plain `info`
object. Paths use ASCII keys starting with `/` and the eight lowercase HTTP
method keys. Operations match strictly by `(path, method)` and never by
`operationId`. Operations may carry optional `parameters` arrays, `responses`
objects, `operationId` strings up to 128 UTF-16 units, and inline
`requestBody` objects with optional `description`, optional `required`, and a
plain `content` object.

All `requestBody.content` keys must be bare concrete `type/subtype` tokens
using ASCII letters, digits, or `!#$&^_.+-`, without wildcards, parameters, or
case-colliding duplicate keys. Only `multipart/form-data` (matched
case-insensitively) participates in part comparison; other concrete media
entries are validated structurally and ignored.

Inside `multipart/form-data`, `schema`, `example`, `examples`, and `encoding`
are the only accepted fields:

- `schema`, when present, must be an inline `type: 'object'` schema with no
  `$ref`, `$dynamicRef`, or composition keywords (`allOf`, `oneOf`, `anyOf`,
  `not`, `if`, `then`, `else`). Its optional `properties` must be a plain
  object of plain property schemas with non-empty, case-distinct names; its
  optional `required` must list unique non-empty strings; and its optional
  `additionalProperties` must be boolean. When `schema` is present, every key
  in `encoding` must exist in `schema.properties`.
- `encoding`, when present, must be a plain object keyed by non-empty,
  case-distinct property names. Each entry may contain only an optional
  `contentType` string.
- `contentType`, when present, must be a comma-separated list of bare concrete
  `type/subtype` tokens trimmed of ASCII spaces or horizontal tabs. Token case
  is normalized to lowercase, list order is ignored, and repeated tokens in
  the same list are deduplicated.
- `example` and `examples` bodies are never interpreted, validated, or echoed
  into diagnostics.

## Comparison semantics

For each retained `(path, method)` operation with `multipart/form-data` on
both sides, each retained property name (matched case-sensitively) that has an
`encoding` entry with an explicit `contentType` list on both sides is
compared. Every normalized media type present in `before` and absent in
`after` produces a `removed-multipart-part-media-type` diagnostic carrying
`path`, `method`, `property`, lowercase `mediaType`, and
`evidenceLevel: 'static_tool'`.

Added alternatives, reordered lists, repeated tokens, sibling parts accepting
the same media type, removed operations, removed request bodies, removed
properties, and properties whose `encoding` or `contentType` is absent on
either side do not produce loss diagnostics. Diagnostics are emitted in
deterministic code-unit order by path, canonical HTTP method order, property
name, and media type. Inputs are not mutated.

## Inconclusive cases, bounds, and limitations

Unsupported media ranges (such as `image/*`, `*/*`, or `*/png`), media type
parameters (such as `; charset=utf-8`), empty or malformed comma-separated
items, non-string `contentType` values, unsupported `encoding` fields (such as
`style` or `headers`), references, schema composition, undeclared `encoding`
properties, duplicate case-colliding property or media keys, and unsupported
OpenAPI versions return one fixed `inconclusive` diagnostic and suppress
partial findings.

Both entire decoded inputs, including uninterpreted fields, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. Cyclic, non-JSON, sparse, or oversized
inputs throw the fixed error `invalid or oversized input`.

This helper provides offline static contract evidence only, bounded by the
`static_tool` ceiling. It does not infer OpenAPI schema-derived default part
media types when `encoding` or `contentType` is omitted, resolve references,
read example payloads, issue network requests, execute Spectral or OpenAPI
diff, or prove runtime behavior. It does not modify shared package exports,
manifests, or sandbox wiring, and it makes no test, drill, or load-test claim.
Callers remain responsible for parsing input safely, detecting duplicate JSON
or YAML keys discarded by parsers, binding documents to trusted revisions, and
attaching verified execution provenance before promoting findings.
