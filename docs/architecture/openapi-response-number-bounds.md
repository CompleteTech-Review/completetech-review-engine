# Offline OpenAPI response number bounds

`compareOpenApiResponseNumberBounds` compares caller-decoded JSON values. It is a
narrow component interpretation of response schemas, not a complete OpenAPI
validator or compatibility verdict. A `complete` result covers only this subset;
an empty result does not establish full compatibility. Unsupported or incomplete
documents yield one fixed `inconclusive` diagnostic. Invalid, cyclic, non-JSON or
oversized input throws `invalid or oversized input`.

The supported document has an OpenAPI 3.0.x or 3.1.x version, optional object
`info`, and `paths`. Paths and the eight lowercase HTTP method keys follow the
response enum comparator's restricted syntax. Operations match by exact path and
method. Only retained operations, exact retained 2xx status codes, and
`application/json` content are paired. New or removed operations and statuses,
non-JSON responses, new or removed properties, and non-number properties do not
produce findings. Request comparisons are outside this component.

The inspected schemas are top-level properties of an inline JSON object schema.
Supported property types are `number` and `integer`; each may use finite numeric
`minimum` and `maximum`. In OpenAPI 3.1, `exclusiveMinimum` and
`exclusiveMaximum` are finite numeric endpoints and are combined with the
corresponding inclusive keyword by choosing the stricter endpoint. Equal
endpoints are exclusive when either applicable keyword is exclusive. In
OpenAPI 3.0, boolean `exclusiveMinimum` and `exclusiveMaximum` apply to their
matching `minimum` and `maximum`; `true` marks that endpoint exclusive, while
`false` leaves it inclusive. A true flag without its numeric companion is
unsupported. The 3.0 boolean and 3.1 numeric forms normalize to the same
internal endpoint so documents can be compared across dialects. A numeric 3.0
flag or boolean 3.1 flag is unsupported. Contradictory or malformed ranges,
missing types on bounded properties, references, compositions and extra schema
keywords are unsupported.
Composition and conditional keywords on retained properties are inconclusive even
when the property has no numeric type; input size and depth limits still apply.

The component reports a lower bound that moves down, an upper bound that moves
up, an exclusive endpoint that becomes inclusive at the same value, or a removed
bound. Tightened and unchanged bounds are silent. A property changing between a
numeric schema and a non-number schema is inconclusive. Diagnostics use fixed
codes and `static_tool` evidence and include only the path, method, status,
property, and relevant numeric endpoints. Inputs are not modified, arithmetic
coercion is not used, and output order is deterministic.

There is no reference resolution or external fetching. The caller must provide
complete documents conforming to this subset and must not remove unsupported
fields before comparison while presenting the result as a complete comparison.
A decoded object cannot reveal duplicate JSON keys lost during parsing. The
caller is responsible for trustworthy decoding, duplicate-key detection,
provenance and binding documents to repository revisions. The helper neither
runs a live tool nor integrates with sandbox execution, UI or review policy.
