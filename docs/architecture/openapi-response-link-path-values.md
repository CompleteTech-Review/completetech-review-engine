# Offline OpenAPI response link `$request.path` value resolution

`compareOpenApiResponseLinkPathValues` compares caller-decoded OpenAPI 3.0 or
3.1 documents and resolves exact `$request.path.<name>` expressions on
response links against the originating operation's effective path parameters
after operation-level overrides. It reports retained links whose source path
parameter disappears or changes name, even when the target operation remains
valid. A complete result covers this subset only and is not an API
compatibility verdict.

## Supported subset and resolution

Documents contain a plain `paths` object, optional plain `info`, ASCII paths,
and the eight lowercase HTTP method keys. Operations may contain `operationId`,
inline parameter arrays, and response objects. Responses use `default` or
three-digit status codes and may contain `description`, `headers`, `content`,
and `links`. Each link specifies exactly one of `operationId` or
`operationRef` and an optional plain `parameters` map from target parameter
names to nonempty expression strings.

Operation IDs must resolve uniquely. `operationRef` supports local JSON Pointer
references of the form `#/paths/{escaped-path}/{method}` within the same
document. Parameter arrays support inline `query`, `header`, `path`, and
`cookie` declarations; path parameters must set `required: true`. Path-level
parameters are inherited per method, and operation-level declarations override
matching `(in, name)` entries (case-insensitive for headers). Query parameters
with the same name never satisfy `$request.path.<name>`. Duplicate parameters
in one array are inconclusive.

Exact `$request.path.<name>` expressions are checked against the source
operation's effective `path` parameters. Other well-formed OpenAPI runtime
expressions (`$url`, `$method`, `$statusCode`, `$request`/`$response` `query`
and `header` scalars, `$request`/`$response` `body` pointers) and plain
constant strings without `{` or `}` are ignored. Any malformed `$request.path`
expression, embedded template expression, or unsupported `$` expression makes
the whole comparison inconclusive.

## Comparison and evidence

In the baseline document, every `$request.path.<name>` expression must resolve
to an effective path parameter of its originating operation; otherwise the
comparison returns `inconclusive`. A link is retained when its source path,
source method, response status, and link name are unchanged. For each retained
link in the updated document, an unresolved exact `$request.path.<name>`
expression emits `missing-response-link-request-path-parameter` with source
method and path, response status, link name, resolved target, affected target
argument, source parameter name, raw expression, and
`evidenceLevel: 'static_tool'`.

Valid simultaneous edits that rename both the source path parameter and the
link expression produce no diagnostic. Newly added links with an unresolved
`$request.path.<name>` expression return `inconclusive`. Methods and response
statuses are evaluated independently, and diagnostics are sorted
deterministically.

Both decoded inputs are bounded to 20,000 visited values, depth 12, 1,000 keys
per object or array entries, and 512 UTF-16 code units per string or key.
Unsupported, ambiguous, or unresolved structures return one `inconclusive`
diagnostic. Cyclic, non-JSON, sparse, or oversized input throws the fixed error
`invalid or oversized input`. The helper is internal to `@ctr/evidence`; it
does not parse input, resolve external references, make network calls, or
establish runtime client behavior.
