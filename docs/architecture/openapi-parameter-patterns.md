# Offline OpenAPI parameter pattern comparison

`compareOpenApiParameterPatterns` is an internal, offline comparator in
`@ctr/evidence`. It compares two caller-decoded JSON values and reports newly
added, changed, or removed `pattern` constraints on retained inline string
parameters in matched `(path, method)` operations. It reuses the supported
parameter identity and effective path/operation override rules described in
[openapi-parameter-serialization.md](openapi-parameter-serialization.md). It is
a narrow static component, not a full OpenAPI validator or client compatibility
check.

`complete` means only that inline string pattern presence and expression text
were compared across retained parameters in matched operations within this
subset. It does not infer whether one expression accepts a subset of another,
interpret regex syntax, or execute a regular expression. An empty result does
not establish API compatibility. `inconclusive` emits one fixed code and
suppresses all change diagnostics when either document or any retained
parameter schema is unsupported. Invalid, cyclic, non-JSON or oversized graphs
throw the fixed error `invalid or oversized input`.

## Supported subset and comparison

The supported document shape and bounds match the parameter serialization
comparator: OpenAPI `3.0.x` or `3.1.x`, `paths`, optional plain object `info`,
inline path and operation parameter arrays, and the supported operation fields.
Path-level parameters are inherited by operations. Operation declarations
override them by `(name, location)` identity. Header names compare
case-insensitively; names in other locations compare case-sensitively. Reserved
headers are ignored. Operations match by exact `(path, method)` pair.

Every retained parameter must have an inline plain object schema containing
only `type: 'string'` and an optional string `pattern`. A missing pattern means
unconstrained. `$ref`, composition keywords, other schema keywords, non-string
schemas, missing schemas, malformed patterns, unsupported fields, and duplicate
parameter identities make the result inconclusive. Added or removed operations
and added or removed parameters are outside the comparison.

For a retained parameter, equal pattern values produce no diagnostic. A
missing-to-present transition emits `added-parameter-pattern`; a present-to-
missing transition emits `removed-parameter-pattern`; and two different
present strings emit `changed-parameter-pattern`. Each diagnostic includes the
path, lowercase method, new parameter spelling and location, and
`evidenceLevel: 'static_tool'`. Pattern strings are deliberately omitted from
static tool context. Results are deterministic and inputs are never mutated.

## Limits

The caller must supply trustworthy, complete decoded documents, detect
duplicate JSON keys lost during parsing, and bind both documents to the intended
repository revisions. This helper performs no network access, external
reference resolution, regex validation or execution, request-body comparison,
or package export. It does not integrate with the sandbox, manifest, CI, UI or
live systems.
