# Offline OpenAPI response divisibility

`compareOpenApiResponseDivisibility` compares caller decoded OpenAPI documents and finds when an explicit `multipleOf` guarantee is removed or relaxed on a retained top-level JSON response property. The helper is bounded and static. `complete` covers only the supported subset below and does not establish API compatibility. Unsupported or ambiguous retained property shapes return one fixed `inconclusive` diagnostic. Invalid, cyclic, non-JSON or oversized input throws `invalid or oversized input`.

## Supported inputs

Documents use OpenAPI `3.0.x` or `3.1.x`, plain `paths`, ASCII path keys and the eight lowercase HTTP method keys. The comparison pairs exact path and method, exact three-digit status, and exact property name, and considers only retained 2xx responses with inline `application/json` object schemas. A property schema is supported only when it is an inline `type: 'number'` schema containing no keywords besides optional `multipleOf`. This deliberately excludes `integer`, bounds, composition, references and other constraints, whose interaction could invalidate a divisibility claim. Other property types are ignored when unchanged.

`multipleOf` must be a positive, finite JSON number. Decimal arithmetic uses the number's canonical JavaScript decimal spelling, including exponent notation, converted to scaled integers; it does not use floating point division. Numeric strings, zero, negative values and non-finite values are unsupported. The decoded JSON number representation is the only accepted representation.

## Comparison and evidence

For a previous step `a` and new step `b`, the old guarantee is preserved exactly when `b / a` is a positive integer. Thus `0.1` to `0.3` preserves the guarantee, while `0.3` to `0.2` relaxes it because values allowed by the new step were excluded by the old one. Removing an old step has its own diagnostic; adding a step where none existed, tightening to a whole multiple, omitted properties, changed statuses and removed operations produce no diagnostic.

Diagnostics are deterministically ordered by path, method, status, then property. Each carries `evidenceLevel: 'static_tool'`; this is schema comparison evidence only and does not claim runtime validation or client impact. Both entire decoded inputs are bounded to 20,000 visited values, depth 12, 1,000 keys per object or array elements, and 512 UTF-16 units per string or key. Callers must provide complete trusted documents, detect duplicate JSON keys lost during parsing and bind documents to the correct revisions. The helper does not resolve references or call external services.
