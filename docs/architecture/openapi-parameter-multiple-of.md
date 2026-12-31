# Offline OpenAPI parameter `multipleOf` comparison

`compareOpenApiParameterMultipleOf` is an internal offline comparator in
`@ctr/evidence`, sibling to `compareOpenApiParameterEnums` and
`compareOpenApiParameterTypes`. It compares two caller-decoded JSON OpenAPI
documents and detects tighter `multipleOf` constraints on retained numeric
query, path, header and cookie parameters. It is a narrow component
interpretation of issue #509, not a full OpenAPI validator or a live
compatibility verdict.

`complete` means only that retained parameters within the supported
unconstrained numeric subset were compared using exact decimal ratios; an empty
result never proves full API compatibility. `inconclusive` suppresses narrowing
diagnostics when either document is invalid, unsupported, ambiguous or contains
a retained parameter whose domain is complicated by `integer`, bounds or enums.
Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset

The supported document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional
plain object `info`. Path keys begin with `/` and contain only ASCII letters,
digits, `_ . / { } ~ -`. Path items contain only optional array `parameters` and
the eight lowercase HTTP method keys (`get`, `put`, `post`, `delete`,
`options`, `head`, `patch`, `trace`). Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters) and
optional plain object `responses`. Request bodies, remote or local `$ref`
references, extensions and other unknown fields make the comparison
`inconclusive`.

Parameters are inline plain objects containing only `name`, `in`, optional
boolean `required` and optional plain object `schema`; locations are `query`,
`header`, `path` or `cookie`. Names match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`.
Path parameters require `required: true`. Duplicate `(name, location)` pairs in
a single list are `inconclusive`. Operation-level parameters override inherited
path-level parameters with the same effective name and location before
comparison. Header name matching is case-insensitive; `query`, `path` and
`cookie` names are case-sensitive. Reserved headers (`Accept`, `Content-Type`,
`Authorization`) are ignored regardless of case at both levels, while same-name
parameters in other locations are still compared.

## Exact decimal ratio comparison

For unconstrained inline `type: 'number'` schemas (with optional positive finite
`multipleOf` and no other keywords), each `multipleOf` value is parsed from its
decimal representation (including scientific exponents) into an exact `BigInt`
decimal `digits * 10^(-scale)`. No floating-point remainder heuristics are used.

- **Addition** (absent before, present as `M_after` after): emits
  `added-parameter-multiple-of` with exact counterexample `M_after / 2`.
- **Relaxation or removal** (`M_before` present, absent after; or
  `M_before / M_after` is an exact integer): produces no diagnostic.
- **Tighter or nondividing replacement** (`M_before / M_after` is not an exact
  integer): emits `tightened-parameter-multiple-of` with exact counterexample
  `M_before`.

Diagnostics carry `path`, `method`, effective `parameter: { name, in }` from
the new document, normalized decimal `before`, `after`, `counterexample` and
`evidenceLevel: 'static_tool'`.

Unchanged pure `{ type: 'string' }` and `{ type: 'boolean' }` parameters are
skipped. Retained numeric parameters using `type: 'integer'`, bounds (`minimum`,
`maximum`, `exclusiveMinimum`, `exclusiveMaximum`) or `enum`/`const` return
`status: 'inconclusive'` with `inconclusive-parameter-multiple-of` and an
explicit `reason` (`'integer-domain'`, `'bounded-domain'` or `'enum-domain'`).
Missing schemas, references, composition keywords (`oneOf`, `anyOf`, `allOf`,
`not`), non-positive or non-numeric `multipleOf` values, exponents beyond
`±1000` and unknown keywords return fixed `status: 'inconclusive'` with
`{ code: 'inconclusive' }`.

## Bounds, determinism and non-goals

Each input document is bounded to 20,000 visited values, depth 12, 1,000 keys
per object or elements per array, and 512 UTF-16 units per string or key,
including unsupported data. Exponents and decimal scales are bounded to `±1000`.
Output diagnostics are deterministically sorted in code-unit order by path,
method and parameter identity, and capped at 256 entries with `truncated: true`
when capped. Inputs are never mutated. Error and diagnostic outputs never echo
unsupported data.

There is no network access, package export change, external tool execution,
Spectral or OpenAPI diff invocation, sandbox integration, CI wiring, UI change
or publication step. The caller must supply trustworthy decoded documents,
detect duplicate JSON keys lost during parsing, authenticate execution and bind
both documents to the intended revisions.
