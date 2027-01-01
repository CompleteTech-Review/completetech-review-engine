# Protobuf RPC map value impact

`diffProtobufRpcMapValueImpact` traces changed protobuf map value types in
normalized message descriptors (`ProtobufInventory`) to retained RPC request and
response directions (`ProtobufServiceInventory`). It follows the matching and
ordering conventions of `diffProtobufRpcFieldImpact`: services and methods match
by exact fully qualified name, and each direction is checked independently only
when its message type is unchanged on both sides.

Map fields are matched inside each retained message by stable field number. A
field rename that keeps its field number and map value type produces no
`changed-map-value-type` diagnostic. When the map value type changes (including
scalar-to-message, message-to-scalar, scalar-to-scalar, or message-to-message
changes), the diagnostic records both the before and after names, a
`fieldRenamed` flag, the before and after value types, and the shortest field
path from the RPC root message.

Reachability uses breadth-first search over `beforeMessages`, sorting outgoing
fields by field number and recording visited message names so recursive or
cyclic descriptors terminate cleanly and yield a deterministic shortest path.
Nested maps are traversed through both ordinary message fields and message-typed
map values.

## Limits

- Only caller-supplied, normalized descriptor inventories are inspected; no
  `.proto` files are parsed, no code is generated, and `buf` or live tools are
  not invoked.
- Graph traversal is bounded by `MAX_GRAPH_VISITS = 10_000` per root message
  and `MAX_IMPACTS = 10_000` emitted diagnostics (in addition to the existing
  1,000 service/message and 10,000 method/field bounds in `diffProtobufRpcs`
  and `diffProtobufFields`). Inputs exceeding a limit throw an error.
- Incomplete or unknown inventories, incomplete reachable messages, and missing
  referenced messages mark the result `inconclusive`.
- All observations carry Tier 0 `static_tool` evidence and make no claim about
  wire compatibility, JSON compatibility, release versioning, or deployed
  clients.
- Package exports and live execution paths are unchanged; this module stays
  internal to `packages/evidence/src/protobuf-rpc-map-value-impact.ts`.
