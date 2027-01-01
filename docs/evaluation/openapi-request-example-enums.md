# OpenAPI request example enum comparison

`compareOpenApiRequestExampleEnums` compares bounded, already decoded OpenAPI 3.0 or 3.1 documents. It pairs retained operations by path and method, JSON media types by their case folded media type, and inline examples by their map key. For each retained property with explicit supported scalar enums, it reads the actual example value from the head document and reports a coordinate only when that value fits the baseline enum and fails the head enum.

Diagnostics contain the path, method, media type, example key, and property name. They never include example or enum values. Missing properties, examples without inline object values, external examples, unsupported property schemas, and references cannot establish a mismatch. References are not resolved. Unsupported document structure returns `inconclusive`; bounded decoded data is inspected without executing requests or performing I/O.

The result is static evidence only. Callers must establish and retain provenance for both decoded documents before treating a finding as verified.
