# Offline OpenAPI response contains loss

`compareOpenApiResponseContainsLoss` compares caller-decoded JSON values. It is
an internal, narrow interpretation of OpenAPI 3.1 response array schemas, not a
complete OpenAPI validator or compatibility verdict. A `complete` result covers
only this subset; an empty result does not establish full compatibility.
Unsupported or incomplete documents yield one fixed `inconclusive` diagnostic.
Invalid, cyclic, non-JSON or oversized input throws `invalid or oversized input`.

The supported document has an OpenAPI 3.1.x version, optional object `info`, and
`paths`. Paths, methods, responses, content and statuses follow the same
restricted syntax as the response number bounds comparison. Operations match by
exact path and method. Only retained operations, exact retained 2xx status codes,
`application/json` content and retained top-level object properties are paired.
New or removed operations, statuses, media types or properties do not produce
findings. Request comparisons are outside this component.

For an array property, the supported guarantee is a `contains` item schema with
optional non-negative safe integer `minContains` and `maxContains`. The default
minimum is one; an omitted maximum is unbounded. The item predicate must be
present, finite JSON data without `$ref`, composition or conditional keywords.
Predicates are compared by deterministic structural serialization, with object
key order ignored and array order retained. A changed predicate is not compared.
Predicates may be nested up to 12 levels below their root; deeper predicates are
unsupported, and the overall input depth and size are bounded separately.
Malformed count ranges, unsupported schema fields, references, composition and
incompatible OpenAPI versions make the result inconclusive.

The component reports a decreased minimum, an increased maximum, a removed
finite maximum, or removal of `contains` with a positive minimum or finite
maximum; tightening and unchanged effective counts are silent. Diagnostics use
fixed codes and `static_tool` evidence and include only path, method, status,
property and the relevant counts. Inputs are not modified, arithmetic coercion is
not used, and output order is deterministic.

There is no reference resolution or external fetching. The caller must provide
complete documents conforming to this subset and must not remove unsupported
fields before comparison while presenting the result as complete. A decoded
object cannot reveal duplicate JSON keys lost during parsing. The caller is
responsible for trustworthy decoding, duplicate-key detection, provenance and
binding documents to repository revisions. The helper neither runs a sandbox
tool nor integrates with sandbox execution, UI or review policy; therefore
Tier 0 sandbox integration and its normalized evidence mapping remain
unverified and require the evidence team to supply the sandbox integration.
