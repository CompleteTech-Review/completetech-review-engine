# OpenAPI dependent request fields

`compareOpenApiRequestDependentFields` compares caller decoded OpenAPI 3.1
documents. It is an internal structural comparator, not a compatibility verdict.
It reports `new-dependent-required-request-field` only when a retained request
operation and JSON media type introduce a field pair that was not already
implied by the old schema. Diagnostics retain the path, method, exact media
type, trigger and companion, and carry `static_tool` evidence. Unsupported
inputs produce one `inconclusive` diagnostic; invalid, cyclic, non JSON or
oversized input throws `invalid or oversized input`.

The supported subset is inline request bodies with JSON media types (`application/json`
and `application/*+json`) and simple object schemas containing only `type`,
declared `properties`, `required` and `dependentRequired`. Required names,
triggers and companions must refer to declared properties. Schema references,
composition, conditional keywords, dependent schemas and other schema keywords
are unsupported. Non JSON media entries are ignored. Requests match by exact
path, method and media type.

The comparison accounts for unconditional `required` fields and transitive
dependencies on both sides. An edge implied by another new edge in the after
schema is omitted, and a pair already implied in the before schema stays quiet.
Removed rules produce no diagnostic. Output order is deterministic and input
graphs are bounded to 20,000 values, depth 12, 1,000 keys per object or array
elements, and 512 UTF-16 units per string or key. Raw example payloads are not
accepted or emitted.

Limitations: the caller must provide complete, correctly paired documents and
detect duplicate JSON keys lost by parsing. Static structural evidence does not
prove runtime validation or broad API compatibility. References are not
resolved, no external tool is run, and there is no sandbox or runtime wiring.
