# Offline OpenAPI response link query source loss

`compareOpenApiLinkQuerySourceLoss` compares caller-decoded OpenAPI 3.0 or 3.1
documents. It detects retained response links whose parameter mapping keeps a
direct `$request.query.<name>` expression after that query parameter disappears
from the source operation's effective parameter set. A complete result covers
only this subset and is not an API compatibility verdict.

## Supported subset and resolution

Documents contain a plain `paths` object, optional plain `info`, ASCII paths,
and the eight lowercase HTTP method keys. Operations may contain `operationId`,
inline `parameters`, and `responses`. Responses use `default` or explicit
three-digit status codes and may contain `description`, `headers`, `content`,
and `links`. Each link has exactly one of `operationId` or `operationRef`; its
optional `parameters` is a plain map of destination parameter names to nonempty
expression strings. Link request body expressions and other link metadata are
accepted but not interpreted.

Link identity follows `openapi-response-link-parameter-loss`: source path and
method, response status, and link name. `operationId` references must resolve
uniquely within the document, and `operationRef` supports local JSON Pointer
references of the form `#/paths/{escaped-path}/{method}`. External, unresolved,
or ambiguous references make the comparison `inconclusive`. Parameter arrays
support inline `query`, `header`, `path`, and `cookie` parameters; path
parameters must be required. Path-level parameters are inherited and
operation-level declarations override matching names and locations (header names
match case-insensitively; query, path, and cookie names are case-sensitive).
Duplicate parameters within a single array return `inconclusive`.

## Comparison and evidence

For each retained link, the comparator inspects bindings where both the
destination binding name and the exact expression string are unchanged between
`before` and `after`. Only direct `$request.query.<name>` references (matching
the supported parameter-name pattern) are checked; other or compound runtime
expressions are left unevaluated.

When the referenced query parameter existed in the source operation's effective
parameter set in `before` and is absent in `after`, the comparator emits
`removed-link-query-source-parameter` with source operation, response status,
link name, destination binding name (`targetParameter`), and source query
parameter identity (`parameter: { name, in: 'query' }`), with
`evidenceLevel: 'static_tool'`. Same-named `header`, `cookie`, or `path`
parameters do not satisfy `$request.query.<name>`. Sample values and raw
expressions are not included in diagnostics.

Removed source operations, removed links, missing prior query declarations,
changed expressions, renamed destination bindings, and target signature changes
do not produce findings. Diagnostics are sorted deterministically.

Both decoded inputs are bounded to 20,000 visited values, depth 12, 1,000 keys
per object or array entries, and 512 UTF-16 units per string or key.
Unsupported or malformed relevant structures return a single `inconclusive`
diagnostic. Cyclic, non-JSON, sparse, or oversized input throws the fixed error
`invalid or oversized input`. The helper is internal to `@ctr/evidence` and runs
offline without parsing raw files, fetching references, or evaluating runtime
expressions.
