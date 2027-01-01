# Offline OpenAPI conditional response fields

`compareOpenApiResponseConditionalFields` compares caller-decoded OpenAPI 3.1
JSON documents to find response field guarantees lost only for specific
discriminator values. It is an internal, bounded `static_tool` helper in
`@ctr/evidence`, not a full JSON Schema evaluator or compatibility verdict.

## Supported subset

- Document root: `openapi` matching `3.1.x`, `paths`, and optional plain
  object `info`. OpenAPI `3.0.x` documents are `inconclusive` because JSON
  Schema `if`/`then` is not part of that subset.
- Paths and operations follow the bounded OpenAPI subset used by sibling
  comparators: ASCII path keys starting with `/`, eight lowercase HTTP methods,
  optional `parameters` arrays, optional `operationId` strings (up to 128
  characters), and explicit three-digit HTTP response status objects.
- Candidate responses are explicit `2xx` responses with `application/json` or
  `application/*+json` media types matched case-insensitively. Non-`2xx`
  responses and non-JSON media types are bounded and shape-checked, but their
  schemas are not evaluated.
- Inline object response schemas may contain `type: "object"`, `properties`,
  optional `required`, optional boolean `additionalProperties`, and simple
  `if`/`then` clauses at top level or inside `allOf`.
- Each clause must inspect a single string discriminator property using `const`
  or `enum` (optionally with `required: [discriminator]` inside `if`), and its
  `then` branch may contain only a non-empty unique `required` array referencing
  declared properties. All clauses in one response must share the same
  unconditionally required string discriminator with a finite `enum` or `const`
  tag domain. Every tag referenced by a clause must belong to that domain.

## Comparison semantics

Responses match by exact `(path, method, status, canonicalMediaType)`. For each
retained response that had conditional clauses in `before`:

- Both schemas must declare the same discriminator as an unconditionally
  required string with a finite `enum` or `const` tag domain.
- `after` may omit all `if`/`then` clauses (for example, when a formerly
  conditional field moves to unconditional `required`).
- For each shared tag (`beforeTags ∩ afterTags`), the comparator computes the
  union of unconditional `required` fields and `then.required` fields from every
  matching clause on each side.
- Every field present in the `before` union for a shared tag but absent from the
  `after` union emits a `lost-conditional-response-field` diagnostic with
  `path`, `method`, `status`, `mediaType`, `discriminator`, `tag`, `field`, and
  `evidenceLevel: 'static_tool'`.
- Tags dropped from the discriminator domain are excluded from `sharedTags` and
  do not emit per-tag loss diagnostics.
- Findings are ordered deterministically by path, method, status, media type,
  tag, and field.

## Unsupported inputs and bounds

References (`$ref`), `else`, `not`, `anyOf`, `oneOf`, multi-property
conditions, non-string discriminators, missing `after` schemas on retained
responses, duplicate case-insensitive media types, duplicate required names or
enum values, and out-of-domain condition tags make the entire comparison
`inconclusive` with a single `{ code: 'inconclusive' }` diagnostic.

Both inputs (including ignored branches and examples) are traversed and bounded
to 20,000 visited values, depth 20, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. Cyclic, non-plain-object, non-JSON, or
oversized inputs throw `invalid or oversized input`.

This helper does not invoke Spectral, `oasdiff`, or any live service, and never
claims tests, drills, or load tests ran.
