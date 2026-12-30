# Offline OpenAPI response discriminator comparison

`compareOpenApiResponseDiscriminators` is an internal comparator in
`@ctr/evidence` for explicit `discriminator.mapping` changes on retained
OpenAPI JSON response `oneOf` unions. It compares two caller-decoded JSON
values by `(path, method, status, mediaType)` and flags removed discriminator
values, retained discriminator values remapped to a different local component
schema, and changed `discriminator.propertyName` values.

`complete` means only that the supported explicit `oneOf` discriminator shape
was compared across retained JSON responses within the documented subset; an
empty result never establishes API compatibility or semantic equivalence of
component schema bodies. `inconclusive` emits one fixed code and suppresses all
findings when either document contains implicit mappings, unresolved or external
references, malformed references, targets outside the declared `oneOf`
alternatives, or ambiguous/unsupported shapes. Invalid, cyclic, non-JSON or
oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths`, optional plain object
`info`, and optional plain object `components` containing only optional plain
object `schemas`. Component schema keys match `^[A-Za-z0-9._-]+$` and map to
plain objects. Component bodies are not semantically inspected or fetched; a
referenced component schema must exist as an own key and must not itself contain
a chained `$ref`.

Path keys begin with `/` and contain only ASCII letters, digits and
`_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys (`get`, `put`, `post`, `delete`, `options`,
`head`, `patch`, `trace`). Operations contain only optional array `parameters`,
optional string `operationId` (at most 128 characters) and required plain object
`responses`.

Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
`default`, range declarations (`2XX`), `$ref`, extensions and malformed status
keys are `inconclusive`. Inline responses may contain only `description`,
`content`, `headers` and `links`.

Response `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards; duplicate spellings differing
only by case are `inconclusive`. JSON media types (`application/json` and
`application/*+json` / `*/*+json`) are matched case-insensitively. Each JSON
media type must define a `schema` with only `oneOf` and `discriminator`:

- `oneOf` is a non-empty array of unique `{ $ref }` objects pointing to local
  component schemas (`^#/components/schemas/[A-Za-z0-9._-]+$`).
- `discriminator` is a plain object with only `propertyName` (non-empty string)
  and `mapping` (non-empty plain object).
- Every `mapping` value must be a valid local component `$ref` that resolves in
  `components.schemas` and belongs to the declared `oneOf` alternatives set.
- Multiple discriminator values may target the same component `$ref`.
- Unmapped `oneOf` alternatives are permitted so removing a mapping entry while
  retaining its alternative in `oneOf` is flagged rather than suppressed.

`anyOf`, `allOf`, `not`, missing or empty `mapping` (implicit mapping),
shorthand mapping names without `#/components/schemas/`, external or relative
references, duplicate `oneOf` alternatives, chained `$ref` targets, inline
schemas inside `oneOf`, and extra schema keywords are `inconclusive`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, responses match by exact status
code (never cross-compared across statuses), and JSON media types match
case-insensitively. Removed operations, removed statuses, removed media types,
and newly added discriminator values produce no diagnostics here. Equivalent
reordering of `oneOf` alternatives, `mapping` keys, paths, statuses, or media
types produces no diagnostics.

For each retained `(path, method, status, mediaType)` union:

- If `propertyName` differs, emit `changed-discriminator-property` with
  `previousPropertyName`, `currentPropertyName` and `evidenceLevel:
'static_tool'`, and do not cross-compare mapping entries under different
  property names.
- Otherwise, for each discriminator value in `before` (sorted by code unit):
  - If absent from `after`, emit `removed-discriminator-value` with
    `discriminatorValue`, `previousRef` and `evidenceLevel: 'static_tool'`.
  - If mapped to a different local `$ref` in `after`, emit
    `remapped-discriminator-value` with `discriminatorValue`, `previousRef`,
    `currentRef` and `evidenceLevel: 'static_tool'`.

Output order is deterministic by code-unit order on path, method, status, media
type and discriminator value. Inputs are not mutated.

The evidence ceiling is `static_tool`. Findings never imply that tests, drills,
load tests, schema fetches or runtime compatibility checks ran.

## Bounds and non-goals

Both decoded inputs, including uninterpreted `headers`, `links`, `example`,
`examples`, `encoding`, non-JSON media objects and component bodies, are bounded
to 20,000 visited values, depth 12, 1,000 keys per object or elements per array
and 512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected.

There is no network access, external schema fetching, package export, policy
change, live execution, CI wiring or UI integration. The caller must supply
trustworthy complete decoded documents, detect duplicate JSON keys lost during
parsing, and bind both documents to the intended repository revisions.
