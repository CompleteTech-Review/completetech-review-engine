# Offline OpenAPI request string pattern delta

`compareOpenApiRequestPatterns` compares caller-decoded OpenAPI documents. It is
an internal, narrow comparator, not a complete OpenAPI validator or a
compatibility verdict. `complete` means only that this supported subset was
compared; an empty result does not establish compatibility. Unsupported or
malformed declarations return one fixed `inconclusive` diagnostic. Invalid,
cyclic, non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

Documents use OpenAPI `3.0.x` or `3.1.x`, `paths`, and optional plain object
`info`. Operation and request-body shapes, path syntax and bounds follow the
[request string limits comparator](openapi-request-string-limits.md). Only
retained operations with an inline `application/json` media type and inline
object schema participate. The schema contains only `type: object` and
optional `properties` and `required`; required names are not compared.
Compositions and references are unsupported. Only
top-level property schemas with `type: string` participate. Their supported
keywords are `pattern`, `minLength`, `maxLength`, `enum` and `format`; malformed
values or contradictory length bounds make the comparison inconclusive. Other
property types are ignored when their schema contains only a string `type`.

## Comparison semantics

Operations match by exact path and lowercase method, media types by exact name,
and properties by exact top-level name. A nonempty pattern added to a retained
string property without an effective old pattern produces
`new-request-string-pattern`. A missing pattern and an empty pattern both mean
unrestricted for this comparison. Replacing one nonempty pattern with a
different nonempty pattern produces `changed-request-string-pattern`: the
direction of compatibility is unknown, so the diagnostic makes no claim that
the replacement is stricter. Removing a pattern, removing a property, adding a
property, adding an operation, or an exact pattern match produces no
diagnostic.

Diagnostics are deterministic by path, method, media type and property. They
contain no pattern text. Patterns are not compiled or evaluated. Query and
path parameters are outside scope. `static_tool` is the maximum evidence level;
the comparator does not claim a concrete client failure or runtime behavior.
Inputs are not mutated.

Both complete decoded documents, including ignored data, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. The caller remains responsible for trustworthy decoding, duplicate
JSON key detection, document completeness, provenance and binding documents to
the correct revisions. This helper does not resolve references, execute tests,
integrate with live systems, or claim full API compatibility.
