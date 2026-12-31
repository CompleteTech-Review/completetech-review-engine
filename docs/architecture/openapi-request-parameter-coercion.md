# Offline OpenAPI request parameter numeric domains

`compareOpenApiRequestParameterCoercion` refines a numeric type change signal for retained request parameters. It uses the same exact operation matching and effective parameter identity as `openapi-parameter-types`: operations match by path and method, path parameters are inherited, operation parameters override by `(name, location)`, and header names match case-insensitively.

The comparator only reasons about inline `number` and `integer` schemas with explicit inclusive `minimum` and `maximum` values that are safe integers. A changed pair of bounds produces `changed-numeric-bounds`. When `number` becomes `integer`, a separate `lost-noninteger` diagnostic gives a concrete fractional value accepted within both old and new bounds, when one is representable. Therefore an empty bound intersection or singleton integral range does not create a type restriction claim. The reverse `integer` to `number` transition does not report lost values.

References, enums, `multipleOf`, unsafe or imprecise endpoints, unsupported parameter serialization, and schemas outside this narrow subset are inconclusive. The comparator does not resolve references or fetch documents. Results are static evidence, not a complete compatibility verdict; callers remain responsible for valid decoding and provenance.
