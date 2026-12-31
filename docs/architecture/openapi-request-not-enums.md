# Offline OpenAPI request `not` enum comparison

`compareOpenApiRequestNotEnums` compares caller decoded JSON values for a narrow
OpenAPI 3.1 subset. It matches retained operations by exact path and method,
`application/json` media types, and retained inline string properties. Each
property needs a nonempty string `enum`; an optional simple `not` may contain
either a nonempty string `enum` or a string `const`. The effective finite domain
is the positive enum with values forbidden by `not` removed.

When the after domain removes values that were accepted before, the comparator
emits `excluded-request-enum-values` with sorted removed strings. If the after
domain is empty while the before domain was not, it emits the separate
`emptied-request-enum-domain` diagnostic. Reordering values, widening, removing
a prohibition, new or removed properties, and new or removed operations do not
produce findings. Diagnostics carry `static_tool` evidence and are ordered by
path, method, and property.

References, composition, malformed enum values, `not` with multiple or
unsupported keywords, and additional constraints on a target string schema
make the whole comparison inconclusive with one fixed diagnostic. There is no
reference resolution, schema solving, network access, or live API request.
Inputs are bounded to 20,000 visited values, depth 12, 1,000 keys or array
elements per container, and 512 UTF-16 units per string or key. Cyclic,
non-JSON, or oversized inputs throw `invalid or oversized input`.

`complete` describes only this finite-domain subset; it is not a full
compatibility verdict. The caller remains responsible for complete trusted
documents, duplicate JSON key detection before decoding, authorization and
binding findings to their source revisions. This helper does not establish
verified provenance or imply that tests, drills, or live API checks ran.
