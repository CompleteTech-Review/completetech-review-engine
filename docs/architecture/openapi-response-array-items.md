# Offline OpenAPI response array item expansion

`compareOpenApiResponseArrayItems` compares caller decoded OpenAPI documents and
reports when a retained JSON response array item schema admits values excluded
by its previous item schema. This is a narrow component interpretation, not an
OpenAPI validator or an API compatibility verdict. `complete` covers only the
supported subset here; an empty result does not establish full compatibility.
Unsupported or incomplete documents produce one fixed `inconclusive` diagnostic.
Invalid, cyclic, non JSON or oversized input throws `invalid or oversized input`.

The supported documents are OpenAPI 3.0.x and 3.1.x documents with `paths`,
optional plain object `info`, exact paths and lowercase HTTP methods. Operations
pair by exact path and method, responses by exact retained 2xx status, and media
types by lowercase exact spelling. Only `application/json` is inspected. The
response schema must be an inline array with one inline primitive `items` schema
of type `string`, `integer`, `number` or `boolean`. Tuple items, references,
composed schemas, additional schema keywords outside the supported subset, and
malformed explicit constraints are unsupported. OpenAPI 3.0 `nullable` is
supported; OpenAPI 3.1 nullability unions are outside this subset.

The comparator recognizes numeric `minimum` and `maximum`, string `minLength`
and `maxLength`, `enum`, and `const`. It reports integer to number, false or
omitted to true nullable in OpenAPI 3.0, removed constraints, relaxed bounds,
and enum expansion. Tightening and number to integer do not produce findings.
Array-level `minItems`, `maxItems` and `uniqueItems` do not affect the item
comparison, including arrays that permit only zero items. New or removed
operations, statuses, media types and item schemas are not compared.

Diagnostics use fixed code `expanded-response-array-item-type`, include the
path, method, status, media type and before/after primitive types, and are capped
at `static_tool` evidence. Output ordering is deterministic and inputs are not
modified. There is no reference resolution, external fetching, tool execution,
manifest wiring or runtime integration. Callers must supply complete decoded
documents, detect duplicate JSON keys lost during parsing, and bind the inputs
to the correct repository revisions.
