# New content on bodyless OpenAPI success responses

`compareOpenApiResponseNoContent` is an internal, offline comparator in
`@ctr/evidence`. It compares two decoded OpenAPI documents and reports when
a successful response first declares content that HTTP precludes. The rules
follow RFC 9110 for [HEAD](https://www.rfc-editor.org/rfc/rfc9110#section-9.3.2),
[204](https://www.rfc-editor.org/rfc/rfc9110#section-15.3.5) and
[205](https://www.rfc-editor.org/rfc/rfc9110#section-15.3.6).

## Comparison

An operation must exist in both documents at the same path and lowercase method.
For each such operation, the comparator checks explicit 204 and 205 responses
and, for HEAD, every explicit 2xx response. A HEAD 204 or 205 counts once.
For example, adding JSON content to both GET 200 and HEAD 200 on the same
path yields one finding for HEAD.

A finding requires a nonempty `content` map after the change and an absent
status, absent `content` or empty map before it. Changing or adding media
types on an already conflicting response produces no further finding.
Descriptions, headers, content removals and removed statuses produce none.
[Response removals](openapi-response-removals.md) remain a separate check.

Each `new-forbidden-response-content` diagnostic contains `path`, `method`,
the three-digit `status` string, sorted lowercase `mediaTypes` and
`evidenceLevel` set to `static_tool`. Diagnostics sort by path, then method
in the order get, put, post, delete, options, head, patch, trace, then status.
No examples, schema values or header values appear in the output.

## Input and limits

The comparator follows the [response media subset](openapi-response-media-delta.md)
for OpenAPI 3.0.x and 3.1.x. It accepts inline response objects and concrete,
case-insensitively unique media names. Either document containing a `$ref` key,
a default response, a range such as `2XX`, malformed response data or another
unsupported shape makes the whole result `inconclusive`. Only the fixed
`inconclusive` diagnostic is returned. A `complete` result covers this subset
alone and cannot establish API compatibility.

Each input, including ignored data, is limited to 20,000 visited values, depth
12, 1,000 keys per object or entries per array and 512 UTF-16 units per key or
string. Cycles, sparse arrays, non-JSON values and exceeded bounds throw
`invalid or oversized input`. Inputs are left unchanged. Callers must detect
duplicate keys while decoding and bind complete documents to the intended
revisions.

The helper makes no requests and performs no reference resolution. It provides
static evidence about declarations only. It does not run Spectral, OpenAPI diff,
a sandbox, tests or drills, or verify server behavior.
