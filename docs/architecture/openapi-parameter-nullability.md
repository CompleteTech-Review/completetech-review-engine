# Offline OpenAPI parameter nullability regression

`compareOpenApiParameterNullability` compares caller-decoded OpenAPI documents.
It reports a retained parameter whose inline primitive OpenAPI 3.0 schema
changes from `nullable: true` to `nullable: false` or omitted. This is a narrow
offline structural comparison, not a complete validator or compatibility
verdict. `inconclusive` emits one fixed diagnostic and suppresses change
findings when the supported subset is ambiguous or unsupported. Invalid,
cyclic, non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

Both documents must be OpenAPI `3.0.x`, with `paths` and optional plain object
`info`. Path keys use the bounded ASCII form used by adjacent OpenAPI evidence
comparators. Path items contain only optional parameter arrays and the eight
lowercase HTTP methods. Operations contain only optional parameter arrays,
optional string `operationId` (up to 128 characters), and optional plain object
`responses`.

Parameters are inline plain objects containing only `name`, `in`, optional
boolean `required`, and `schema`. Locations are `query`, `header`, `path`, and
`cookie`; names use `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Path parameters
require `required: true`. Schemas must be inline plain objects containing only
an explicit primitive `type` (`string`, `number`, `integer`, or `boolean`) and
optional boolean `nullable`. Omitted `nullable` means false. References,
missing schemas or types, arrays, objects, unions and additional schema
keywords are unsupported. Duplicate identities in a parameter list are
ambiguous. Header identity is case-insensitive; other locations are
case-sensitive.

## Comparison semantics

Operations pair by exact path and HTTP method. Path-level parameters are
inherited by each operation; operation parameters replace path-level
parameters with the same location and normalized name. Effective parameters
pair by exact location and normalized name. A diagnostic is emitted only when
the parameter exists on both sides, was nullable before, and is non-nullable
after. An omitted optional parameter remains distinct from an explicitly
nullable parameter: additions and removals produce no finding. Requiredness
does not affect nullability. Changes of location, nullability relaxations, and
unchanged false values produce no findings. Diagnostics preserve the new
parameter spelling, are ordered deterministically, and use `static_tool`
evidence. Request bodies are not inspected.

## Bounds and limitations

Each complete input graph is bounded to 20,000 visited values, depth 12, 1,000
keys per object or elements per array, and 512 UTF-16 units per string or key.
Bounds include ignored response values. The comparator does not resolve
references, infer runtime serialization, validate complete OpenAPI semantics,
or establish wire behavior. Callers remain responsible for complete decoded
documents and duplicate JSON-key detection. No network, CI, UI, or live system
integration is implied.
