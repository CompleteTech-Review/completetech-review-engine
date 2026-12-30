# OpenAPI request tuple prefix comparison

`compareOpenApiRequestTuplePrefix` compares caller-decoded OpenAPI 3.1 documents
and reports primitive restrictions added by `prefixItems` at an existing
position in a retained request array. Operations match by exact path and method;
request bodies match by exact, case-insensitive media type. A diagnostic is
emitted only when the old and new `minItems`/`maxItems` ranges admit a concrete
length that reaches the position and the old schema admits a primitive value
excluded by the new position schema. Integer is treated as a subset of number.

The supported array subset has `type: array`, optional `prefixItems` containing
primitive `type` schemas, optional boolean `items` or primitive `type` schema,
and optional nonnegative safe integer `minItems` and `maxItems` up to 1000.
Unspecified `items` permits any JSON value. Unsupported fields, references,
composition, malformed structures, and ambiguous media type keys make the whole
comparison `inconclusive`, with one fixed diagnostic. Non-array request schemas
are outside the comparison. The helper never resolves references or attempts
general schema subsumption.

A complete empty result means no restriction was established within this subset;
it does not establish API compatibility. Diagnostics are deterministic and
capped at `static_tool`; no tests, drills, load tests, or runtime checks are
implied. Inputs are bounded to 20,000 values, depth 12, 1,000 object keys or
array entries, and 512 UTF-16 units per string/key. Cyclic, non-JSON, or
oversized graphs throw `invalid or oversized input`.
