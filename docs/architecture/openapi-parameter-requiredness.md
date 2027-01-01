# Offline OpenAPI required query, header, and cookie parameters

`compareOpenApiParameterRequiredness` compares two caller-decoded JSON values.
It reports a query, header, or cookie parameter that is required in the newer
document when the matching parameter was absent or optional in the older
document, on an operation retained at the same path and method. This is a
narrow offline helper, not a complete OpenAPI validator or an API compatibility
verdict. It extends the scope of `compareOpenApiRequiredParameters` to cover
`cookie` parameters while leaving `compareOpenApiRequiredParameters` unchanged.

`complete` means only that required query, header, and cookie changes in the
supported subset were compared. An empty result does not establish API
compatibility. `inconclusive` emits one fixed code and suppresses all findings
when a document uses unsupported or ambiguous structures. Invalid, cyclic,
non-JSON, or oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset

Documents must contain `openapi` (`3.0.x` or `3.1.x`) and a plain object `paths`,
with optional plain object `info`. Path keys begin with `/` and contain only
ASCII letters, digits, `_ . / { } ~ -`. Path items contain only optional
parameter arrays and the eight lowercase HTTP method keys. Operations contain
only optional parameter arrays, optional string `operationId` (at most 128
characters), and optional plain object `responses`.

Parameters are inline plain objects containing `name`, `in`, optional boolean
`required`, and optional plain object `schema`. Only `query`, `header`, and
`cookie` locations are supported. Names use ASCII letters, digits, `_ . -`,
start with a letter, digit, or `_`, and are at most 128 characters. An omitted
`required` value means `false`. References (`$ref`) and unsupported parameter
fields or locations (such as `path` parameters) make the result `inconclusive`.
Schema contents are bounded but not interpreted.

Path-level parameters are inherited by each operation. Operation-level
parameters replace path-level declarations with the same location and name.
Removing an operation-level override restores the inherited path-level
declaration. Duplicate declarations within one parameter array are ambiguous and
make the result `inconclusive`.

Query and cookie names are matched case-sensitively; header names are matched
case-insensitively. Parameters in different locations may share the same name.
`Accept`, `Content-Type`, and `Authorization` headers are ignored regardless of
case, matching `compareOpenApiRequiredParameters`; same-name parameters in
`query` or `cookie` locations are still compared. Diagnostics preserve the new
parameter's spelling.

## Comparison semantics and evidence

Operations match by exact `(path, method)` pair, never by `operationId`.
Removed and added operations produce no diagnostics. Optional additions produce
no diagnostics. For a retained operation, each new required query, header, or
cookie parameter, and each optional-to-required transition, produces a
diagnostic with:

- `code`: `'new-required-parameter'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in }`, where `in` is `'query'`, `'header'`, or `'cookie'`
  and `name` preserves the spelling from the newer document
- `evidenceLevel`: `'static_tool'`

Findings are ordered deterministically by path, method, location, and parameter
identity. Inputs are not modified. The validator version belongs to this helper,
not the input documents.

## Bounds and offline limits

Each input is limited to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key. Bounds include
unsupported data. Plain JSON objects and dense arrays are expected. Diagnostics
do not include unsupported input data.

The caller supplies complete decoded documents and is responsible for checking
duplicate JSON object keys that a parser may discard, authenticating execution,
and binding documents to the correct repository and revisions. This helper does
not parse OpenAPI, resolve references, fetch schemas or network resources,
inspect runtime requests, assess schema compatibility, run external tools, or
establish live API behavior. Static findings do not prove provenance,
authorization, or test execution.
