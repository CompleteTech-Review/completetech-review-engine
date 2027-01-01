# Offline OpenAPI request example string lengths

`compareOpenApiRequestExampleLengths` compares caller decoded OpenAPI documents
in a deliberately narrow subset. A `complete` result covers retained inline
examples under the rules below; it is not a general compatibility verdict.
Unsupported structures produce one fixed `inconclusive` diagnostic and suppress
partial findings. Invalid, cyclic, non JSON, or oversized input throws
`invalid or oversized input`.

## Supported subset

Documents use OpenAPI 3.0.x or 3.1.x with `paths` and optional object `info`.
The helper matches lowercase HTTP method and exact path. It inspects inline
request bodies and the exact `application/json` media type. Within that media
type, the schema must be an inline object schema with direct properties. The
compared property must be a direct inline `type: string` property with optional
nonnegative safe integer `minLength` and `maxLength` bounds. Omitted minimum
means zero and omitted maximum is unbounded. Contradictory bounds are
inconclusive. Other scalar types are outside this comparison.

Only named media `examples` with inline object `value`s are considered. The
same path, method, media type, example name, and direct string property must
exist in both documents, and its decoded string value must be unchanged. A
diagnostic is emitted only when that value met both old bounds and violates a
new bound. Values are measured in Unicode code points (so a supplementary
character counts as one); combining sequences are not normalized. Example
contents never appear in diagnostics. External examples and unresolved
references are inconclusive; single unnamed `example` values are unsupported.
Composed schemas, nested properties, and unsupported schema keywords are
inconclusive. Response changes are not compared.

Inputs are already decoded, so duplicate JSON keys discarded by the decoder
cannot be detected. The bounded input allows at most 20,000 visited values,
depth 16, 1,000 keys per object or elements per array, and 512 UTF-16 units per
string or key. Plain JSON objects and dense arrays are expected.

## Evidence limits

Diagnostics contain only stable location and example-name metadata, the
property name, the violated bound and measured length, plus `static_tool`
evidence. The helper performs no parsing, network access, reference resolution,
request execution, provenance verification, or binding to repository
revisions. Callers must establish provenance before assigning evidence. It
does not extend request schema comparison or claim tests, drills, load tests,
CI results, or full API compatibility. It is internal to `@ctr/evidence`.
