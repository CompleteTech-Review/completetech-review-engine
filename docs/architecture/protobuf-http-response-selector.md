# Offline protobuf HTTP response_body selector comparison

`diffProtobufHttpResponseSelectors` extends ReleaseGuard's offline HTTP binding
checks to the `response_body` selector on caller-decoded `google.api.http`
annotations. It matches retained services and methods by full service name and
method name, and inspects a method only when its request type, response type,
and client/server streaming flags are unchanged.

Bindings are matched across the primary and additional binding positions by
explicit HTTP verb and path template. Reordering bindings or promoting an
additional binding into the primary position does not trigger diagnostics. An
omitted `responseBody` and an explicitly empty `responseBody` (`""`) both
normalize to `""` (whole-response projection).

When a matched route changes its normalized `response_body` selector—even if the
request `body` selector stays unchanged—the comparator emits
`changed-response-body-selector` with:

- `changeKind`: `whole-to-field`, `field-to-whole`, or `field-to-field`
- `beforeResponseBody` and `afterResponseBody`
- `beforeSource` and `afterSource` when supplied on the matching bindings
- `evidenceLevel: 'static_tool'`

Incomplete or unknown descriptor inventories and incomplete services mark the
result `inconclusive` while still reporting selector changes observed on matched
bindings.

## Validation bounds

Inputs are caller-normalized synthetic data validated with the bounds and
identity rules of `diffProtobufRpcs`, plus:

- at most 10,000 total HTTP bindings per inventory and 1,000 additional bindings
  per method (sparse arrays rejected)
- uppercase HTTP verbs matching `/^[A-Z][A-Z0-9-]{0,15}$/`
- path templates of length 2..2048 starting with `/`, without `?`, `#`, or
  control characters
- optional `body` and `responseBody` selectors up to 256 characters with no
  control characters
- relative, traversal-free `source.file` paths (1..512 characters) with safe
  positive integer line numbers
- duplicate `(verb, path)` pairs within a single method rejected as ambiguous

Output diagnostics are deterministically ordered and capped at `static_tool`
evidence.

## Limits

This helper does not invoke `protoc` or any external tool, does not decode raw
`.proto` files or descriptor sets, does not infer protobuf wire-format changes,
does not analyze HTTP template overlap, and does not prove that a gateway or
transcoder is deployed. It remains internal to `@ctr/evidence`: package exports,
tool execution, and runtime wiring are unchanged. Callers remain responsible for
authenticated extraction and binding each inventory to its intended revision.
