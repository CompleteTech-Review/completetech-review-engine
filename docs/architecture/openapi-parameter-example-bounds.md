# Offline OpenAPI query parameter example bounds

`compareOpenApiParameterExampleBounds` compares two caller-decoded OpenAPI
documents. It reports a retained query parameter's unchanged inline numeric
example when a changed schema bound makes that example invalid. This is a narrow
static comparison, not a complete OpenAPI validator or compatibility verdict.
An empty result does not establish API compatibility. Unsupported or malformed
documents return one fixed `inconclusive` diagnostic; invalid, cyclic, non-JSON
or oversized graphs throw `invalid or oversized input`.

## Input contract

Both documents must be OpenAPI `3.1.x`, with a plain object `paths` and optional
plain object `info`. Operations match by exact path and lowercase HTTP method.
Only inline query parameters are included. Path-level parameters apply to each
operation, then an operation declaration replaces a path declaration with the
same case-sensitive name. Duplicate declarations in one scope are inconclusive.
Parameter references are not resolved.

Parameters contain only `name`, `in: 'query'`, optional boolean `required`, an
inline `schema`, and optional numeric `example`. Schemas contain only `type`
(`integer` or `number`) and finite numeric `minimum`, `maximum`,
`exclusiveMinimum`, and `exclusiveMaximum`. Inclusive and exclusive forms for
the same direction cannot coexist; contradictory endpoints are inconclusive.
OpenAPI 3.0 boolean exclusivity, references, non-numeric examples, numeric
strings, and other schema forms are unsupported. Parameters without an example
are accepted and do not produce findings.

## Comparison and evidence

Only parameters present on both versions with the same name, numeric example,
and schema type are compared. A finding requires the example to satisfy all old
bounds and violate a newly changed effective bound. Inclusive equality is
allowed; exclusive equality is a violation. The diagnostic contains
`parameter-example-out-of-bounds`, exact `path` and `method`, the parameter's
`{ name, in: 'query' }`, the violated keyword, and `evidenceLevel: 'static_tool'`.
The example value and schema endpoints are never echoed. Output order is
deterministic by operation and parameter name.

Inputs are caller-decoded and not mutated. Each graph is bounded to 20,000
visited values, depth 12, 1,000 keys or array entries, and 512 UTF-16 units per
string or key. The caller remains responsible for complete documents, duplicate
JSON key detection, provenance, and binding documents to repository revisions.
This helper performs no parsing, reference resolution, network access, runtime
validation, or provenance verification. Its evidence ceiling is `static_tool`.
