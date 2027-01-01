# OpenAPI response link header source loss

`compareOpenApiResponseLinkHeaderLoss` compares caller-decoded OpenAPI 3.0 or
3.1 JSON values. It reports when a retained link parameter keeps the same literal
`$response.header.<name>` expression, but that header was declared on the matching
source response before and is no longer declared afterward. Matching is scoped by
source path, HTTP method, response status, link name and parameter name. Header
names compare case-insensitively. A parameter expression changed to a different
header is treated as a different mapping, so a repaired expression does not retain
a loss finding.

Only inline response links and inline response header declarations are inspected.
Literal parameter values, other expression forms, links absent from either side,
and source headers already absent before the change do not produce findings.
Header `$ref` declarations and header names that conflict under case folding make
the comparison inconclusive. Findings carry `evidenceLevel: 'static_tool'`.

This is bounded static evidence, not a complete OpenAPI validator or runtime
check. Each complete input is limited to 20,000 visited values, depth 12, 1,000
keys or array elements, and 512 UTF-16 units per string or key. Unsupported or
ambiguous supported-subset input returns a fixed inconclusive result; invalid,
cyclic, non-JSON or oversized object graphs throw. The caller must provide
complete decoded documents and detect duplicate JSON object keys lost by parsing.
No references are resolved, and no network resources or live APIs are accessed.
