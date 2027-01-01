# Offline OpenAPI server variable choices

`compareOpenApiServerVariableChoices` compares caller-decoded OpenAPI documents
to detect removed URL variable `enum` alternatives on retained server templates.
This is a narrow offline structural comparison, not a complete OpenAPI validator
or runtime compatibility verdict. `inconclusive` emits one fixed diagnostic and
suppresses change findings when the supported subset is ambiguous or
unsupported. Invalid, cyclic, non-JSON, sparse, or oversized graphs throw
`invalid or oversized input`.

## Supported subset

Both documents must be OpenAPI `3.0.x` or `3.1.x` plain objects with `paths`
and optional `info` and `servers`. Path keys use the bounded ASCII form shared
by adjacent OpenAPI evidence comparators. Path items allow only optional
`servers`, optional `parameters` arrays, and the eight lowercase HTTP methods.
Operations allow only optional `servers`, optional `parameters` arrays,
optional string `operationId` (up to 128 characters), optional plain object
`responses`, and optional plain object `requestBody`.

Explicit `servers` lists must be arrays of inline plain objects with a
non-empty string `url`, optional string `description`, and optional plain object
`variables`. Duplicate exact `url` templates within the same explicit server
list are ambiguous and return `inconclusive`. Every `{name}` placeholder in
`url` must use `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$` and have a matching entry
in `variables`; unclosed or unmatched braces return `inconclusive`.

Each variable entry must be an inline plain object containing only required
string `default`, optional string `description`, and optional `enum`. When
`enum` is present, it must be a non-empty array of unique strings containing
`default`. Omitted `enum` represents an unconstrained variable. Missing or
non-string `default`, `default` outside `enum`, empty/duplicate/non-string
`enum`, missing variable definitions for URL placeholders, `$ref`, and unknown
keywords return `inconclusive`.

## Comparison semantics

Explicit server lists are compared strictly within matching scopes: document
scope, exact path scope, or exact `(path, method)` operation scope. Effective
server inheritance is excluded; an omitted `servers` list does not inherit from
parent scopes. Within each matching scope, retained server entries pair by exact
`url` template, then retained variable entries pair by exact variable name.

A diagnostic is emitted only when a variable is explicitly enumerated before and
after, and at least one prior `enum` value is absent after. Reordered unchanged
enums, removed restrictions (enumerated to unconstrained), newly added
restrictions (unconstrained to enumerated), and non-retained templates produce
no findings.

Diagnostics report `code: 'removed-server-variable-choices'`, the matching
`scope`, `variable` name, `beforeCount`, `afterCount`, `removedCount`, and
`evidenceLevel: 'static_tool'`. Enum values and example URL templates are never
echoed in diagnostics. Results are ordered deterministically by scope, template
order, and variable name.

## Bounds and limitations

Each input graph is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array, and 512 UTF-16 units per string or key. Bounds
include ignored fields. The comparator does not perform effective server
inheritance, external reference resolution, URL resolution, or network access.
Package exports and runtime wiring are intentionally unchanged. No CI, UI, or
live system integration is implied.
