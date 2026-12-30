# Offline OpenAPI 3.1 request const narrowing

`compareOpenApiRequestConstNarrowing` compares caller-decoded OpenAPI 3.1
documents for retained JSON request body properties newly restricted to a
single scalar constant. It is an internal, narrow comparator for APIShield
(`@ctr/evidence`), not a complete OpenAPI or JSON Schema validator and not a
general compatibility verdict. `complete` covers only the documented subset;
an empty result does not establish API compatibility. `inconclusive` emits a
single fixed code and suppresses change diagnostics when a supported document
shape cannot be interpreted. Invalid, cyclic, non-JSON or oversized graphs
throw the fixed error `invalid or oversized input`.

## Supported subset

Documents must declare `openapi` matching `3.1.x`, plain object `paths`, and
optional plain object `info`. Path items and operations follow the same
bounded subset as `openapi-request-properties`. Operations match by exact
path, lowercase HTTP method, canonical lowercase JSON media type
(`application/json` or structured `*+json` suffixes), and top-level property
name. Shared `operationId` values do not merge or conflate operations.

Request bodies must be inline plain objects with optional string
`description`, optional boolean `required`, and plain object `content`. Each
media entry allows only `schema`, `example`, `examples` and `encoding`;
non-JSON media entries are validated for shape and ignored. Case-insensitive
duplicate media types are rejected as inconclusive. JSON media entries must
supply an inline object schema with `type: 'object'`, optional plain object
`properties`, optional unique-string array `required`, and optional boolean
`additionalProperties`.

Each property schema accepts only `type`, `const` and `enum` and must define
one of:

- an explicit primitive domain (`string`, `number`, `integer`, `boolean`,
  `null`, or a non-empty unique array of those primitive type names);
- a single finite scalar `const` (`string`, `number`, `boolean` or `null`);
- a non-empty finite scalar `enum` with unique values.

If `type` is combined with `const` or `enum`, every value must match at least
one declared type; contradictions, `const` combined with `enum`, references
(`$ref`), composition keywords (`oneOf`, `anyOf`, `allOf`, `not`, `if`, `then`,
`else`), non-scalar constants, non-primitive types (`object`, `array`) and
unknown keywords return `inconclusive`.

## Comparison semantics

Values preserve JSON type identity (`boolean` `true` differs from `string`
`"true"`, `number` `1` differs from `string` `"1"`). `-0` and `0` are treated
as the same JSON number. A `const` and a single-element `enum` holding the
same typed scalar are normalized as equivalent singletons.

For each retained property whose `after` domain is a singleton:

- If `before` is an equivalent singleton (including `const` vs singleton
  `enum`), no diagnostic is emitted.
- If `before` is a different singleton (including a JSON type change such as
  boolean to string), `request-property-const-changed` is emitted.
- If `before` is a finite multi-value enum or an explicit primitive domain
  that permits at least one other value, `request-property-const-narrowed` is
  emitted. Restricting `type: 'null'` to `const: null` emits nothing because
  no previously valid value is excluded.

Optionality changes alone (for example a required property becoming optional
with the same value domain), widened domains, removed properties and non-JSON
media types produce no diagnostic. Diagnostics carry `evidenceLevel:
'static_tool'` and deterministic path, method, media type and property
ordering. Body samples, examples and constant literal values are never
included in diagnostics. Inputs are not mutated.

## Bounds and non-goals

Both decoded inputs, including ignored or unsupported data, are traversed and
bounded to 20,000 visited values, depth 12, 1,000 keys per object or elements
per array, and 512 UTF-16 units per string or key. Plain JSON objects and
dense arrays are required.

The helper performs no network access, does not resolve references, does not
run Spectral or OpenAPI diff, does not integrate with sandbox execution, and
never claims test, drill or load-test evidence. It is internal to
`@ctr/evidence` and is not added to public package exports.
