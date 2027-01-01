# Offline protobuf HTTP body selector reachability

A method can keep `POST /items` and the body selector `item.display_name`
while the request schema renames field 7 from `display_name` to `title`.
`diffProtobufHttpSelectorReach` reports `broken-body-selector` at
`display_name` (zero-based index 1) in the message referenced by `item`.
If `item` becomes a scalar, the walk stops at `item` (index 0).

## Inputs and matching

The caller supplies decoded [HTTP inventories](protobuf-rpc-http-binding-loss.md)
as `beforeRpcs` and `afterRpcs`, and [message inventories](protobuf-field-mask-paths.md)
as `beforeMessages` and `afterMessages`. The caller must authenticate the inputs
and pair each revision's annotations with its descriptors.

Match by fully qualified service name, method name, verb and exact path template.
Both message types, both streaming flags and the body string must stay unchanged.
The HTTP binding comparator handles removed routes and changed selector strings.
A route can move between primary and additional positions. Each observation
records both positions and copies the supplied annotation locations into
`beforeSource` and `afterSource`. Verb and path distinguish additional bindings
independently of list order.

## Path comparison

Empty and `*` selectors need no field walk. For explicit dot paths, start at
the RPC request type and follow exact proto field names. Each intermediate
field must be a singular message. Any declared terminal field counts as
reachable. The walk consumes one segment per step, including on recursive types.
A path must resolve before the edit to qualify as newly broken.

The first failure identifies the parent message, segment, index and reason
(`missing-field`, `repeated-intermediate` or `non-message-intermediate`).
An observed blocking field can also supply `afterFieldSource`. Each distinct
request type and selector pair is walked once. Every affected route gets its
own result in service, method, verb and path order, after any inventory and
service notices.

Missing roots, unavailable imported descriptors and incomplete messages produce
side-specific notices and an `inconclusive` result. An incomplete or unknown
inventory or incomplete retained service also makes the result inconclusive.
Missing fields require a complete message inventory and descriptor. Directly
observed changes can still be reported when other data is missing.

## Bounds and scope

Per revision, the HTTP comparator allows 1,000 services, 10,000 methods,
10,000 bindings and 1,000 additional bindings per method. Verb, path and body
limits are 16, 2,048 and 256 characters. The path comparator allows 1,000
messages and 10,000 fields per revision, with 1,000 distinct retained paths
and 10,000 total segments across those paths. Each explicit path permits 32
segments of up to 128 characters each. Invalid identifiers, duplicate routes
within a method, ambiguous fields, invalid source references and exceeded
bounds throw `invalid normalized input`.

This internal comparison produces only `static_tool` evidence. It performs no
descriptor extraction, network lookup or tool execution. It does not interpret
JSON aliases, URL template variables, response selectors or gateway-specific
rules for terminal fields. It cannot establish wire compatibility, deployed
gateway behavior or release safety.
