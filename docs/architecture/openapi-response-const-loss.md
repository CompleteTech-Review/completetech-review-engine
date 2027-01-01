# OpenAPI response constant loss

`compareOpenApiResponseConstLoss` compares caller decoded OpenAPI 3.0 or 3.1
documents inside `@ctr/evidence`. It reports a retained required scalar response
property when its explicit head schema replaces the base constant with a
different constant or permits a wider domain. Diagnostics identify the path,
method, exact status and property; they never include example or constant
values. A singleton enum is equivalent to the same constant. Null, booleans,
numbers and strings retain their JSON scalar identity.

The supported subset is inline top level object properties in exact
`application/json` responses. The response status must be an exact three digit
status and operations match by exact path and method. Only properties required
in both schemas are compared; removed or optionalized properties are left to
response removal checks. Request compatibility and general schema resolution
are outside this helper. Scalar property schemas may use `type`, `const`, and
`enum`; composite constraints, references, extra keywords, malformed enums and
contradictory constraints make the comparison inconclusive when encountered
for a retained required base constant.

`complete` describes only this narrow comparison and does not establish overall
API compatibility. `inconclusive` emits one fixed diagnostic and suppresses
partial findings. Unsupported data is not echoed. Decoded inputs are bounded
to 20,000 visited values, depth 12, 1,000 keys or array elements, and 512
UTF-16 units per string or key. Invalid, cyclic, non-JSON or oversized input
throws `invalid or oversized input`.

Evidence is `static_tool`. The caller must provide complete trustworthy
documents, detect duplicate JSON keys lost during parsing, and bind both
documents to the intended repository revisions. No live tool, sandbox,
reference resolution, test execution or client compatibility check is implied.
