# Offline OpenAPI response extra fields

`compareOpenApiResponseExtraFields` compares caller-decoded OpenAPI JSON values.
It reports a relaxed response contract when a retained inline object schema for
an explicit success response changes from `additionalProperties: false` to
`true` or omits the keyword. In OpenAPI 3.0, omission permits additional
properties. The finding describes the schema guarantee only: it does not assert
that a response contains extra fields or that a client failed. This is a narrow
static comparison, not a complete OpenAPI validator or compatibility verdict.
`complete` means only that the supported subset was compared. `inconclusive`
emits one fixed code and suppresses findings when either document is unsupported
or ambiguous. Invalid, cyclic, non-JSON or oversized graphs throw
`invalid or oversized input`.

## Supported subset

Both documents must use OpenAPI `3.0.x`, with `paths` and optional plain object
`info`. Paths and operations use the bounded subset from [the operation delta](openapi-operation-delta.md):
ASCII path keys beginning with `/`, eight lowercase HTTP methods, optional
parameter arrays, optional operation IDs and explicit response maps. Response
keys are three-digit status codes. Default responses, ranges, references,
extensions and malformed status keys are inconclusive. Inline responses may
contain only `description`, `content`, `headers` and `links`.

Only retained explicit `2xx` responses with an `application/json` media entry
and an inline schema of `type: object` are compared. The supported schema keys
are `type`, `properties`, `required` and `additionalProperties`. Properties,
when present, are inline objects with at most a string `type`; required names
must be unique and refer to listed properties. `additionalProperties` may be a
boolean. A schema-valued setting, composition, reference, non-object schema or
other unsupported schema shape makes the whole comparison inconclusive. A
missing schema or removed JSON media entry is skipped because it no longer
provides a retained inline object schema. Other media types are bounded but not
interpreted.

## Comparison semantics

Operations match by exact path and method, statuses by exact code, and JSON
media type names case-insensitively. A diagnostic is emitted only when the old
schema explicitly sets `additionalProperties: false` and the retained new
schema either sets it to `true` or omits it. Omitted `additionalProperties` in
the old schema is already open by default; inverse changes and unchanged
settings produce no finding. Removed operations and statuses are left to their
own detectors. Findings include path, lowercase method, status and
`static_tool` evidence, ordered deterministically by path, method and status.
The output contains no schema values or examples.

## Bounds and limits

Both entire decoded documents, including uninterpreted values, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array,
and 512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. The caller remains responsible for trustworthy complete decoding,
detecting duplicate JSON keys lost during parsing, authenticating execution and
binding documents to repository revisions. This helper does not resolve
references, fetch documents or claim runtime behavior. Its evidence ceiling is
`static_tool`.
