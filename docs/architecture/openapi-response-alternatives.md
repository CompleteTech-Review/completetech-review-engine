# OpenAPI response alternatives

`compareOpenApiResponseAlternatives` compares caller-decoded OpenAPI documents
offline. It reports newly possible tag values for retained operations, exact
response statuses and media types. Findings carry `static_tool` attribution and
do not establish a client failure or full schema compatibility.

## Supported subset

The comparator supports response media schemas with `type: 'object'` and an
inline `oneOf` array of at least two inline object branches. Each branch must
have a `required` string array and a common required property whose schema is
exactly `{ type: 'string', enum: [value] }`. The common property must be
unambiguous and every branch value must be unique. Branch order and description
text do not affect identity. A discriminator may be omitted or specify only a
`propertyName` equal to the common tag property. Mappings and other discriminator
forms are inconclusive.

The surrounding document supports OpenAPI 3.0.x and 3.1.x, exact three-digit
response status keys, and concrete media type keys. Operations match by exact
path and method; responses by exact status; media types are matched
case-insensitively. Added tags are sorted. Removed tags alone produce no
diagnostic. When the tag property changes between retained locations, the
comparison is inconclusive.

Optional tag properties, duplicate tag values, references, malformed or
ambiguous branches, unsupported schema keywords, and inconsistent discriminator
selection return one `inconclusive` diagnostic without partial findings.
Invalid, cyclic, non-JSON or oversized input throws `invalid or oversized
input`. Both inputs are bounded to 20,000 visited values, depth 16, 1,000 keys
per object or elements per array, and 512 UTF-16 units per string or key.

This helper does not resolve references, execute OpenAPI tooling, or prove
general JSON Schema equivalence. Callers remain responsible for supplying
complete decoded documents and binding them to the correct repository and
revisions.
