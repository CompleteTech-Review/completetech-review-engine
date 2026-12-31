# Offline OpenAPI required cookie parameters

`compareOpenApiCookieContract` compares two caller-decoded JSON values. It
reports a cookie parameter that is required in the newer document when the
matching cookie parameter was absent or optional in the older document, on an
operation retained at the same path and method. This is a narrow offline
comparison focused on cookie parameters, complementing
`compareOpenApiRequiredParameters` (which covers `query` and `header`
locations). It is not a complete OpenAPI validator or an API compatibility
verdict.

`complete` means only that required cookie parameter changes in the supported
subset were compared. An empty result does not establish API compatibility.
`inconclusive` emits one fixed code and suppresses all findings when a document
uses unsupported or ambiguous structures. Invalid, cyclic, non-JSON, sparse or
oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset

Documents must contain `openapi` (`3.0.x` or `3.1.x`) and a plain object `paths`,
with optional plain object `info`. Path keys begin with `/` and contain only
ASCII letters, digits, `_ . / { } ~ -`. Path items contain only optional
parameter arrays and the eight lowercase HTTP method keys. Operations contain
only optional parameter arrays, optional string `operationId` (at most 128
characters), and optional plain object `responses`.

Parameters are inline plain objects containing `name`, `in`, optional boolean
`required`, and optional plain object `schema`. Supported locations are
`cookie`, `query`, `header`, and `path` (with `required: true` required for
`path`). Only `cookie` parameters participate in diagnostics; unrelated `query`,
`header`, and `path` declarations are validated for structure and duplicates and
then ignored. Names use ASCII letters, digits, `_ . -`, start with a letter,
digit or `_`, and are at most 128 characters. An omitted `required` value means
false. References and unsupported parameter fields or locations make the result
inconclusive. Schema contents are bounded but not interpreted.

Path-level parameters are inherited by each operation. Operation-level
parameters replace path-level declarations with the same location and name.
Duplicate declarations within one parameter array are ambiguous and make the
result inconclusive. Cookie names are matched case-sensitively by exact spelling,
so `Session` and `session` are distinct parameters. `Accept`, `Content-Type`
and `Authorization` headers are ignored regardless of case when validating
parameter arrays, matching `compareOpenApiRequiredParameters`.

## Comparison semantics and evidence

Operations match by exact `(path, method)` pair, never by `operationId`.
Removed and added operations produce no diagnostics. For a retained operation,
each newly required cookie parameter, and each optional-to-required transition,
produces a diagnostic with:

- `code`: `'new-required-cookie'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in: 'cookie' }` with exact cookie spelling
- `evidenceLevel`: `'static_tool'`

Findings are ordered deterministically by path, method and parameter identity.
Inputs are not modified. The validator version belongs to this helper, not the
input documents.

## Bounds and offline limits

Each input is limited to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key. Bounds include
unsupported data. Plain JSON objects and dense arrays are expected; sparse arrays
and cyclic or non-JSON values throw `invalid or oversized input`. Diagnostics do
not include unsupported input data.

The caller supplies complete decoded documents and is responsible for checking
duplicate JSON object keys that a parser may discard, authenticating execution,
and binding documents to the correct repository and revisions. This helper is
internal to `@ctr/evidence` and does not parse OpenAPI, resolve external
documents or references, inspect cookie values, fetch network resources, run a
server or external tools, or establish live API behavior. Static findings do not
prove provenance, authorization, or test execution.
