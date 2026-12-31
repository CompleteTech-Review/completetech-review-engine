# Offline OpenAPI multipart part media changes

`compareOpenApiMultipartEncoding` compares caller-decoded OpenAPI documents. It
is an internal, narrow structural comparator, not a complete OpenAPI validator
or compatibility verdict. `complete` covers only this subset; an empty result
does not establish compatibility. An unsupported or ambiguous shape in either
document returns one fixed `inconclusive` diagnostic. Invalid, cyclic,
non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x` or `3.1.x`, a plain `paths` object, optional plain
object `info`, ASCII path keys, and the eight lowercase HTTP method keys.
Operations match by exact path and method and may contain optional parameter
arrays, response objects, operation IDs up to 128 characters, and inline request
bodies. Bodies may contain only `description`, `required`, and a plain `content`
object. Media objects may contain only `schema`, `example`, `examples`, and
`encoding`.

Only `multipart/form-data` media entries participate. Their `encoding` must be
a nonempty plain object keyed by named parts. Each part encoding must contain
only an explicit `contentType` string. That string is a comma-separated list of
concrete `type/subtype` names. Wildcards, parameters, empty entries, duplicate
media names, duplicate part names ignoring case, absent declarations, and
unsupported encoding fields are inconclusive. This intentionally avoids
inferring OpenAPI defaults from part schemas. References are not resolved.

## Comparison semantics

For retained operations with supported multipart entries, exact named parts
are compared. Each concrete media type present in the old part's explicit list
but absent from the new list produces `removed-multipart-part-media-type` with
the path, method, part name, normalized media type, and `static_tool` evidence
level. Media type and part ambiguity is rejected case-insensitively; list order
has no meaning. Added media types, added or removed parts, added or removed
operations, and operations without multipart content do not produce findings.
Diagnostics are deterministic by operation, part name, and media type. Inputs
are not mutated. The helper remains internal to `@ctr/evidence`.

## Bounds and evidence limits

Both entire decoded values, including data not interpreted here, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. The caller must supply complete decoded documents and account for
duplicate JSON keys lost during parsing.

This is offline static evidence with a `static_tool` ceiling. It does not
resolve references, execute requests, run Spectral or OpenAPI diff, or prove
runtime behavior. It does not integrate with sandbox execution, manifests, CI,
the UI, or live systems, and it makes no test, drill, or load-test claim.
