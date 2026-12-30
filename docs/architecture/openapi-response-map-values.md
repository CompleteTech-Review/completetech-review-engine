# Offline OpenAPI response map value types

`compareOpenApiResponseMapValues` compares caller-decoded OpenAPI documents and reports incompatible value-type changes on retained JSON response maps defined by an explicit `additionalProperties` schema. It is an internal, bounded static comparator; `complete` covers only this subset and does not establish general API compatibility. `inconclusive` returns one fixed diagnostic when either document contains an unsupported or ambiguous relevant shape. Invalid, cyclic, non-JSON or oversized input throws `invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x` or `3.1.x`, a plain `paths` object, ASCII path keys and the eight lowercase HTTP method keys. Operations have optional string `operationId` (at most 128 UTF-16 code units) and a plain `responses` object. Responses use explicit three-digit status codes (`100`-`599`) and inline response objects.

For JSON media types (`application/json` or `*+json`, matched case-insensitively with duplicate canonical keys treated as inconclusive), the media object must contain an inline object schema limited to `type: 'object'` and a plain `additionalProperties` schema. The `additionalProperties` schema must contain only an explicit primitive `type` (`string`, `integer`, `number` or `boolean`).

Schema references (`$ref`), composition (`allOf`, `oneOf`, `anyOf`, `not`), boolean `additionalProperties` (`true` or `false`), missing `additionalProperties`, mixed map shapes (named `properties`, `required`, `patternProperties`, or other keywords), and non-primitive or union `type` values return `inconclusive`. Changes to whether extra fields are allowed are intentionally kept separate from value-type compatibility.

## Comparison semantics

Operations match by exact path and method, responses by exact status code, and media types by canonical lowercase name. Each retained map compares `afterType` against `beforeType`:

- `integer` is treated as a subset of `number`.
- Narrowing from `number` to `integer` produces no diagnostic.
- Widening from `integer` to `number`, or switching to any other primitive type outside the old domain, emits `incompatible-response-map-value-type` with `path`, `method`, `status`, `mediaType`, `location: 'additionalProperties'`, `beforeType`, `afterType` and `evidenceLevel: 'static_tool'`.
- Equivalent maps (same value type, reordered keys, or differing media-type casing) produce no diagnostic.
- Added or removed operations, statuses and media types produce no diagnostic here.

Diagnostics are emitted in deterministic code-unit order by operation, status and media type. No network resolution or API call is made, and inputs are not mutated. Public exports from `@ctr/evidence` remain unchanged.

Both entire decoded documents are bounded to 20,000 visited values, depth 12, 1,000 keys per object or elements per array, and 512 UTF-16 units per string or key. Callers remain responsible for supplying complete trusted documents, detecting duplicate JSON keys discarded during parsing and associating documents with the correct revisions. This helper supports the offline static analysis layer for APIShield (#509) and does not execute live tests or resolve external references.
