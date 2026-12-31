# Offline OpenAPI 3.1 request discriminator target delta

`compareOpenApiRequestDiscriminatorTargets` compares caller-decoded OpenAPI 3.1
documents to detect when a retained JSON request discriminator value is
redirected to a different local component schema or loses its explicit mapping.
It is an internal, narrow comparator, not a complete OpenAPI validator or a
compatibility verdict. `complete` covers only the documented subset; an empty
result does not establish API compatibility. `inconclusive` emits one fixed
code and suppresses change diagnostics when a supported document shape cannot
be interpreted or when diagnostic output would exceed the cap. Invalid, cyclic,
non-JSON or oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.1.x`), `paths`, optional plain object `info`,
and optional `components` containing only optional plain object `schemas`.
Component schema keys match `^[A-Za-z0-9._-]+$` and map to plain objects.
Paths use the same bounded ASCII path form as `compareOpenApiRequestProperties`.
Path items contain only optional parameter arrays and the eight lowercase HTTP
method keys. Operations contain only optional parameter arrays, optional
response objects, optional string operation IDs (at most 128 characters),
optional arrays of unique non-empty tag strings, and optional request bodies.
Operations match by exact path and method.

A request body is an inline object containing only optional string
`description`, optional boolean `required`, and a plain `content` object. A
body participates only when it has an exact `application/json` media entry
with an inline media object containing only `schema`. Non-discriminator object
schemas (without `oneOf` or `discriminator`, and without `$ref`, `$dynamicRef`,
`allOf`, `anyOf`, or `not`) are skipped so untouched siblings do not block
comparison.

A participating schema must be an inline object containing only `oneOf` and
`discriminator`:

- `oneOf` is a non-empty array of unique `{ $ref }` objects pointing to local
  component schemas (`#/components/schemas/<name>`) that exist in
  `components.schemas`. Alternative ordering has no meaning.
- `discriminator` contains only a non-empty string `propertyName` and a plain
  object `mapping` of non-empty discriminator values to local component schema
  references (`#/components/schemas/<name>`). Every mapping target must exist
  in `components.schemas` and appear in `oneOf`.
- Explicit mappings whose key matches a `oneOf` schema name while pointing to a
  different schema are treated as ambiguous implicit collisions and return
  `inconclusive`.

Missing `mapping` (implicit-only mapping), dangling targets, mapping targets
outside `oneOf`, remote/relative/non-component references, JSON Pointer escapes,
`allOf`, `anyOf`, `not`, `$ref` at schema root, `$dynamicRef`, duplicate
`oneOf` entries, OpenAPI 3.0 documents, and changed `propertyName` values all
return `inconclusive`. The comparator never resolves or fetches remote content.

## Comparison semantics

For each operation retained at the same exact path and method where both sides
have supported discriminator schemas with the same `propertyName`:

- If a discriminator value present in `before.mapping` maps to a different
  local component schema in `after.mapping`, the helper emits
  `changed-request-discriminator-target` with `path`, `method`, `propertyName`,
  `discriminatorValue`, `beforeTarget`, `afterTarget`, `operationId` (when
  present on the `after` operation), sorted `tags` (from the `after` operation),
  and `evidenceLevel: 'static_tool'`.
- If a discriminator value present in `before.mapping` is absent from
  `after.mapping`, the helper emits `removed-request-discriminator-mapping`
  with the same operation and tag identity fields and `beforeTarget`, without
  `afterTarget`.

A removed explicit mapping does not prove that the server rejects requests
carrying that discriminator value; implicit mapping or server-side handling may
still accept it. Tag renames do not hide changes because operations match by
exact path and method, and diagnostics reflect the retained operation's sorted
`after` tags. New discriminator values, reordered `oneOf` alternatives,
reordered mapping keys, untouched siblings, new operations, and removed
operations produce no diagnostic.

Diagnostics are sorted deterministically by `path`, `method`, `propertyName`,
`discriminatorValue`, and `code`. Inputs are not mutated. The helper is
internal to `@ctr/evidence` and is not added to shared exports, runtime wiring,
or evidence ceilings.

## Bounds and limitations

Both entire decoded values, including uninterpreted component schemas and
unsupported data, are bounded to 20,000 visited values, depth 12, 1,000 keys
per object or elements per array, and 512 UTF-16 units per string or key.
Plain JSON objects and dense arrays are expected. Diagnostic output is bounded
to 1,000 entries; exceeding that cap returns `inconclusive`. Error and
diagnostic outputs never echo unsupported input.

The caller must supply trustworthy complete documents, detect duplicate JSON
keys lost during parsing, authenticate execution, and bind documents to the
correct repository and revisions. A `static_tool` diagnostic is only a
structural observation from this helper; it does not compare the contents of
referenced component schemas, resolve remote references, run Spectral or
OpenAPI diff, integrate with sandbox execution, or claim runtime test, drill,
or load-test evidence.
