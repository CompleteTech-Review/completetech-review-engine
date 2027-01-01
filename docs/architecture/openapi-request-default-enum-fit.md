# Offline OpenAPI request default enum fit

`compareOpenApiRequestDefaultEnumFit` compares two caller-decoded JSON OpenAPI
documents and reports retained request body defaults that are excluded by a
changed inline `enum`.

It is a narrow internal comparator inside `@ctr/evidence`, not a complete
OpenAPI validator or compatibility verdict. `complete` means only that supported
inline schemas with explicit `enum` and `default` values were compared within
the documented subset; an empty result never establishes API compatibility.
`inconclusive` emits one fixed code and suppresses all findings when either
document is unsupported, incomplete, or ambiguous (including unresolved `$ref`
or composition keywords). Invalid, cyclic, non-JSON, or oversized graphs throw
the fixed error `invalid or oversized input`.

## Supported subset

- Documents have `openapi` (`3.0.x` or `3.1.x`), `paths`, and optional plain
  object `info`.
- Path keys begin with `/` and contain only ASCII letters, digits, and
  `_ . / { } ~ -`.
- Path items contain only optional array `parameters` and the eight lowercase
  HTTP method keys (`get`, `put`, `post`, `delete`, `options`, `head`, `patch`,
  `trace`).
- Operations contain only optional array `parameters`, optional string
  `operationId` (at most 128 characters), optional `responses`, and optional
  inline `requestBody`.
- Request body `content` keys must be bare concrete `type/subtype` tokens
  without parameters or wildcards. Media types are matched case-insensitively,
  and duplicate spellings differing only by case are `inconclusive`.
- Schemas are inspected recursively through inline `properties` objects. Any
  `$ref` or composition keyword (`oneOf`, `anyOf`, `allOf`, `not`), empty or
  duplicate `enum`, or unsupported keyword is `inconclusive`.
- OpenAPI `3.1.x` type arrays (for example `['string', 'null']`) are supported;
  OpenAPI `3.0.x` supports scalar `type` and boolean `nullable`.

## Comparison semantics and evidence limits

Operations match by exact `(path, method)`, media types match
case-insensitively by canonical `type/subtype`, and schemas match by exact
`propertyPath`. Identical property paths on other operations or media types are
compared independently.

A `retained-request-default-excluded-by-enum` diagnostic is emitted only when:

1. Both `before` and `after` declare an explicit inline `enum` at the same
   operation, media type, and property path.
2. The `before` schema declares a `default` that is admitted by `before`'s
   `enum` and (when declared) `type`/`nullable` constraint.
3. The `after` schema retains the exact same `default` value.
4. The `after` schema's `enum` no longer includes that value.

Value equality is strict JSON equality with no type coercion: `null`, `false`,
`0`, `'null'`, `'false'`, `'0'`, and `''` are kept strictly distinct.

The following produce no diagnostic:

- Enum narrowing that leaves the default valid.
- Simultaneous repair where the default changes to a different value.
- Removal of the default in `after`.
- Already invalid baselines where `before`'s default was not admitted.
- Absent enums on either side, removed operations, or removed properties.

Each diagnostic includes `path`, `method`, `mediaType`, `propertyPath`,
`beforeLocation` and `afterLocation` (RFC 6901 JSON Pointers with `~` and `/`
escaped), and `evidenceLevel: 'static_tool'`. Default values are never echoed
in diagnostics or errors.

## Evidence ceiling and non-goals

The evidence ceiling is `static_tool`. Findings report a static schema
inconsistency only; they never imply that clients actually use declared
defaults, or that tests, drills, load tests, or live compatibility checks ran.

Both decoded inputs are bounded to 20,000 visited values, depth 20, 1,000 keys
per object or elements per array, and 512 UTF-16 units per string or key. This
helper does not parse files, resolve references, fetch network resources, or
modify shared exports, manifests, CI, or live sandbox execution.
