# Offline OpenAPI link body source loss

`compareOpenApiLinkBodySourceLoss` compares caller decoded OpenAPI 3.0 or 3.1
documents to check retained response links whose parameter expressions read a
field from `$response.body#/...`. For each retained link with an unchanged
target operation, it compares explicit local object schemas by source operation,
response status, and lowercased media type. A complete result covers this subset
only and is not an API compatibility verdict.

## Supported subset and resolution

Documents contain a plain `paths` object, optional plain `info`, ASCII paths,
and the eight lowercase HTTP method keys. Operations may contain `operationId`,
parameter arrays, and response objects. Responses use `default` or explicit
three digit status codes and may contain `description`, `headers`, `content`,
and `links`.

Each response link has exactly one of `operationId` or `operationRef`; its
optional `parameters` map binds target parameter names to nonempty expression
strings. `operationId` values must resolve uniquely within the document.
`operationRef` supports local JSON Pointer references of the form
`#/paths/{escaped-path}/{method}` resolved in the same document.

Response body field expressions must start with `$response.body#/` and are
parsed as RFC 6901 JSON Pointers. Escape sequences `~1` and `~0` are decoded to
`/` and `~` in order, so property names containing slashes or tildes match
literal schema keys. Non-body expressions (such as `$request.header.*` or
`$request.path.*`) and bare `$response.body` / `$response.body#` are ignored.

Response media type objects are matched case-insensitively. Duplicate media
types differing only by case are inconclusive. Explicit local schemas must have
`type: 'object'` with inline `properties` and unique `required` string arrays.
Unrelated media types with non-object primitive schemas (such as `text/plain`)
or without a previously guaranteed source at the referenced pointer do not
produce findings.

## Comparison and evidence

A link is retained when source path/method, response status, and link name are
unchanged and its resolved target operation is unchanged. When a parameter
binding in `before` points to a guaranteed (present and required along the
entire nested path) source in a given media type, the comparator checks the
binding's expression in `after` against the matching media type schema:

- If the parameter expression was replaced with another valid `$response.body#/...`
  expression whose target path is guaranteed in `after`, no diagnostic is
  emitted.
- If the media type was removed, or if any segment along the path is missing or
  no longer an object, the comparator emits `lost-link-body-source` with
  `reason: 'absent'`.
- If a segment along the path is still present but is no longer listed in its
  parent's `required` array, the comparator emits `lost-link-body-source` with
  `reason: 'optional'`.

Resolution walks from the root segment outward, so a removed or optional parent
object is reported at the parent segment (`atPath`, `segment`, `segmentIndex`)
rather than at deeper child segments.

Each finding carries `source`, `status`, `link`, `parameter`, `mediaType`,
`pointer`, `segments`, `reason`, `atPath`, `segment`, `segmentIndex`, and
`evidenceLevel: 'static_tool'`. Diagnostics are sorted deterministically.

## Input limits and unsupported cases

Both complete decoded inputs follow the bounds in
`openapi-response-link-parameter-loss.ts`: 20,000 visited values, 1,000 keys per
object or array entries, and 512 UTF-16 units per string or key. The maximum
nesting depth is 16 (increased from 12 to accommodate nested response object
schemas, matching `openapi-response-array-enums.ts` and
`openapi-response-example-fit.ts`). Cyclic, non-JSON, sparse, or oversized input
throws the fixed error `invalid or oversized input`.

The following cases return one `inconclusive` diagnostic:

- External or local `$ref` references (references are never fetched or resolved).
- Schema unions and composition keywords (`oneOf`, `anyOf`, `allOf`, `not`,
  `if`/`then`/`else`, `dependentSchemas`, `patternProperties`).
- Array-valued `type` (such as `type: ['object', 'null']`) and `nullable: true`.
- Malformed `$response.body` pointers (missing leading `/`, invalid `~` escape
  sequences, or syntax such as `$response.body.id`).
- Unresolved, ambiguous, or malformed links and parameter declarations.
- Duplicate media type names differing only in case.

The helper is internal to `@ctr/evidence`; it does not parse raw YAML/JSON,
resolve external references, evaluate live responses, or establish runtime
client behavior.
