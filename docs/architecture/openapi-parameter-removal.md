# Offline OpenAPI parameter declaration removal

`compareOpenApiParameterRemoval` compares two caller-decoded JSON values and reports explicitly declared request parameters that are absent in the newer document on operations retained in both documents. It is a narrow offline comparison of parameter declarations, not a complete OpenAPI validator or a runtime compatibility verdict. A finding describes a declaration loss and does not assert that the server necessarily rejects an old request.

`complete` means supported inline parameter declarations were compared within the documented subset. An empty result does not establish API compatibility. `inconclusive` emits one fixed diagnostic and suppresses all removal findings when either document is unsupported or ambiguous. Invalid, cyclic, non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

This helper follows `openapi-parameter-types` for bounds and scope. Documents use OpenAPI `3.0.x` or `3.1.x`, `paths`, and optional plain object `info`. Path keys begin with `/` and contain only ASCII letters, digits, `_ . / { } ~ -`. Path items contain only optional array `parameters` and the eight lowercase HTTP method keys. Operations contain only optional `parameters`, optional string `operationId` (up to 128 characters), and optional plain object `responses`. Other fields at these levels, including `components` and `$ref`, make the comparison inconclusive.

Parameters are inline plain objects containing only `name`, `in`, optional boolean `required`, and optional plain object `schema`; locations are `query`, `header`, `path`, and `cookie`. Names match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Path parameters require `required: true`. Duplicate `(name, location)` pairs in one list are inconclusive. Operation parameters replace path-level parameters with the same identity. Header names are case-insensitive; names in other locations are case-sensitive. `Accept`, `Content-Type`, and `Authorization` headers are ignored. Schema contents are bounded as JSON values but not interpreted.

## Comparison semantics

Operations match by exact `(path, method)`, never by `operationId`. Dropped or added operations and added parameters do not produce findings. If an operation removes an override while the path-level parameter with the same identity remains, the parameter is still effectively declared and no removal is reported. Moving a parameter to a different location or changing the case of a query or cookie parameter name produces a removal for the old identity. Type changes and requiredness changes on retained parameters do not produce removal findings.

Each absent declaration on a retained operation produces a `removed-parameter-declaration` diagnostic with the exact `path` and `method`, the removed parameter spelling from the older document (`{ name, in }`), and `evidenceLevel: 'static_tool'`. Diagnostics use deterministic code-unit order by operation and parameter identity. Inputs are not mutated.

## Bounds and non-goals

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per object or elements per array, and 512 UTF-16 units per string or key, including unsupported data. Plain JSON objects and dense arrays are expected. Error and diagnostic outputs do not echo unsupported data.

The comparator performs no network access, external tool execution, or reference resolution. Callers must provide complete decoded documents and account for duplicate JSON keys lost during parsing. It does not integrate with package barrels, a sandbox, manifest, CI, UI, or live systems.
