# OpenAPI response header pattern comparison

The internal `compareOpenApiResponseHeaderPatterns` comparator checks bounded OpenAPI 3.0.x JSON input for explicit, nonempty `pattern` values on inline string schemas attached to response headers. It matches the same path, operation, explicit status, and case-insensitive header identity in both documents. A retained header whose explicit pattern disappears receives `removed-response-header-pattern`; a retained explicit pattern whose text changes receives `changed-response-header-pattern`. Added patterns and headers, removed headers, and added or removed statuses are outside this check.

Diagnostics include the path, method, status, lowercase header identity, and `static_tool` evidence level. They do not include pattern text. Patterns are compared as opaque strings: the comparator does not compile them, execute them, or infer regex inclusion. Output ordering is deterministic.

The comparator returns an inconclusive result for unsupported OpenAPI versions, references, unsupported schemas, content-based headers, malformed declarations, and duplicate case-insensitive header identities. Inputs are bounded and inspected offline; no network access is used. The existing response removal checker remains responsible for headers that are absent from the new response.
