# Offline OpenAPI parameter type changes

`compareOpenApiParameterTypes` compares two caller-decoded JSON values and reports changed explicit primitive types on parameters retained by operations retained in both documents. It is a narrow offline component interpretation of OpenAPI, not a complete validator or compatibility verdict.

`complete` means supported inline primitive schemas were compared within the documented subset. An empty result does not establish API compatibility. `inconclusive` emits one fixed diagnostic and suppresses all change findings when either document is unsupported, ambiguous, or contains an unsupported schema on a retained parameter. Invalid, cyclic, non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x` or `3.1.x`, `paths`, and optional plain object `info`. Path keys begin with `/` and contain only ASCII letters, digits, `_ . / { } ~ -`. Path items contain only optional array `parameters` and the eight lowercase HTTP method keys. Operations contain only optional `parameters`, optional string `operationId` (up to 128 characters), and optional plain object `responses`. Other fields at these levels make the comparison inconclusive.

Parameters are inline plain objects containing only `name`, `in`, optional boolean `required`, and optional plain object `schema`; locations are `query`, `header`, `path`, and `cookie`. Names match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Path parameters require `required: true`. Duplicate `(name, location)` pairs in one list are inconclusive. Operation parameters replace path-level parameters with the same identity. Header names are case-insensitive; names in other locations are case-sensitive. `Accept`, `Content-Type`, and `Authorization` headers are ignored.

## Comparison semantics

A supported schema is an explicit inline plain object containing only one `type` field, whose value is `string`, `number`, `integer`, or `boolean`. References, missing schemas or types, arrays, objects, type unions, and additional schema keywords (including formats, enums, constraints, and composition) are unsupported. If either side of a retained parameter has an unsupported schema, the whole comparison is inconclusive.

Operations match by exact `(path, method)`, never by `operationId`. Removed or added operations and parameters are outside this comparison. Requiredness changes do not produce findings. Each changed type produces a `changed-parameter-type` diagnostic with the exact path and method, effective parameter spelling from the new document, `oldType`, `newType`, and `evidenceLevel: 'static_tool'`. Diagnostics use deterministic code-unit order by operation and parameter identity. Inputs are not mutated.

## Bounds and non-goals

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per object or elements per array, and 512 UTF-16 units per string or key, including unsupported data. Plain JSON objects and dense arrays are expected. Error and diagnostic outputs do not echo unsupported data.

The comparator performs no network access or reference resolution. Callers must provide complete decoded documents and account for duplicate JSON keys lost during parsing. It does not run Spectral or OpenAPI diff and does not integrate with a sandbox, manifest, shared exports, CI, UI, or live systems.
