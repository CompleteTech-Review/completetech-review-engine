# Offline OpenAPI path template parity

`compareOpenApiPathTemplateParity` compares two caller-decoded OpenAPI documents
and checks whether each operation's path template placeholders agree with its
effective `in: "path"` parameter declarations. It compares the complete base
and head parity inventories so unchanged errors are distinguishable from newly
introduced regressions and resolved issues. This is a narrow offline check, not
a complete OpenAPI validator or a runtime routing verifier.

`complete` means only that path template parity in the supported subset was
evaluated across both documents. An empty diagnostic list does not establish
API compatibility or live routing behavior. `inconclusive` emits one fixed code
and suppresses all findings when either document contains unsupported,
ambiguous, or malformed structures. Invalid, cyclic, non-JSON, or oversized
graphs throw the fixed error `invalid or oversized input`.

## Supported subset

Documents must contain `openapi` (`3.0.x` or `3.1.x`) and a plain object `paths`,
with optional plain object `info`. Path keys begin with `/` and contain only
ASCII letters, digits, `_ . / { } ~ -`. Path templates must have balanced,
non-empty, non-nested `{name}` placeholders whose names match parameter naming
rules (`/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/`) and are unique within the path.
Unclosed braces, unmatched closing braces, empty braces, nested braces,
duplicate placeholders, or invalid placeholder names make the result
inconclusive.

Path items contain only optional parameter arrays and the eight lowercase HTTP
method keys (`get`, `put`, `post`, `delete`, `options`, `head`, `patch`,
`trace`). Operations contain only optional parameter arrays, optional string
`operationId` (at most 128 characters), and optional plain object `responses`.

Parameters are inline plain objects containing `name`, `in`, optional boolean
`required`, and optional plain object `schema`. Supported locations are
`query`, `header`, `path`, and `cookie`. Names use ASCII letters, digits,
`_ . -`, start with a letter, digit or `_`, and are at most 128 characters. An
omitted `required` value means `false`. References (`$ref`) and unsupported
parameter fields or locations make the result inconclusive. Schema contents are
bounded but not interpreted.

Path-level parameters are inherited by each operation. Operation-level
parameters replace path-level declarations with the same `(in, identity)` key.
Duplicate declarations within one parameter array are ambiguous and make the
result inconclusive. Header names are matched case-insensitively and `Accept`,
`Content-Type` and `Authorization` headers are ignored regardless of case,
matching the existing parameter comparators. `path`, `query` and `cookie` names
are case-sensitive. A parameter with the same name in `query`, `header` or
`cookie` does not satisfy a path template placeholder.

## Parity issues and inventory comparison

For each operation in either document, the helper computes the effective path
parameters and emits findings for:

- `missing-path-parameter`: a template placeholder has no matching effective
  `in: "path"` declaration.
- `optional-path-parameter`: an effective `in: "path"` declaration has
  `required !== true` (either `false` or omitted).
- `stray-path-parameter`: an effective `in: "path"` declaration has no matching
  placeholder in the path template. If a stray declaration is also optional,
  both `stray-path-parameter` and `optional-path-parameter` are emitted.

Base and head inventories are compared across all operations (including added
and removed operations). Each diagnostic has:

- `code`: `'path-template-parity-issue'`
- `change`: `'added'` (present only in head), `'unchanged'` (present in both
  base and head), or `'resolved'` (present only in base)
- `path`: exact path string
- `method`: lowercase HTTP method
- `name`: placeholder or parameter name
- `issue`: `'missing-path-parameter'`, `'stray-path-parameter'`, or
  `'optional-path-parameter'`
- `evidenceLevel`: `'static_tool'`

Diagnostics are sorted deterministically by `path`, `method`, `issue`, and
`name`. Inputs are never mutated. The validator version belongs to this helper,
not the input documents.

## Bounds and offline limits

Each input is limited to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key. Bounds apply to
ignored and unsupported data as well. Only plain JSON objects, dense arrays,
finite numbers, booleans, strings, and `null` are accepted.

This helper does not parse OpenAPI YAML/JSON, resolve `$ref` references, infer
server routing, make network requests, execute external tools (such as Spectral
or OpenAPI diff), or establish live API behavior. Findings carry
`evidenceLevel: 'static_tool'` to preserve the issue's evidence ceiling without
claiming tool execution or runtime verification.
