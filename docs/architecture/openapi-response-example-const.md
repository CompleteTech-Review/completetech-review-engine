# Offline OpenAPI response example const

`compareOpenApiResponseExampleConst` is a bounded offline comparator for caller-decoded
OpenAPI 3.1 documents. It reports when a retained named inline example in retained
`application/json` content for a retained `2xx` response was valid under its previous
scalar property type and now conflicts with an explicit scalar `const`.

The supported scalar types are `string`, `integer`, `number`, `boolean` and `null`.
Values are compared without coercion: a number differs from its string spelling, a
boolean differs from its string spelling, and `null` differs from the string `"null"`.
Absent example properties are not compared. A prior missing property, unsupported
property schema or value that did not match the prior scalar type provides no evidence
of a regression. If both the constant and example change and the new example matches
the new constant, no finding is emitted.

Operations match by exact path and lowercase method, responses by exact `2xx` status,
media types case-insensitively as `application/json`, examples by exact name, and
properties by exact name. Renamed or removed examples are ignored. External examples
and example references are unavailable and are never fetched or resolved. Unsupported
documents or schemas return one fixed `inconclusive` diagnostic; invalid, cyclic,
non-JSON or oversized graphs throw `invalid or oversized input`.

Findings contain only `invalid-response-example-const`, path, method, status,
`application/json`, example name, property name and `static_tool` evidence level. They
omit values, summaries and descriptions. Output order is deterministic and inputs are
not mutated. An empty complete result covers only this supported subset and does not
establish full schema or API compatibility. The helper does no parsing, I/O, provenance
verification, URL or `$ref` resolution, and is not wired into exports or execution.

Both inputs, including ignored sections, are limited to 20,000 visited values, depth 16,
1,000 object keys or array elements, and 512 UTF-16 units per string or key. Plain JSON
objects and dense arrays are expected.
