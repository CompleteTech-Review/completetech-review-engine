# Protobuf RPC field impact

`diffProtobufRpcFieldImpact` connects `diffProtobufFields` observations to retained
service methods. A service and method match by exact fully qualified service name
and method name. Each request or response direction is considered independently
when that direction keeps the same fully qualified message type on both sides.
This lets one shared message change produce a sorted field observation for every
retained method direction that references it, without confusing messages that
share a short name in different packages.

The result includes removed fields and changed field types, with the service,
method, direction, message type, field number and supplied source references.
Field renames at a stable number are passed through the field comparator and do
not become field impacts unless the declared type also changes. RPC method
removals and changed request or response types remain the responsibility of
`diffProtobufRpcs`; a changed direction is not matched, while another unchanged
direction may still be compared.

Incomplete or unknown message inventories, incomplete message descriptors, and
missing referenced messages produce an `inconclusive` result. Each incomplete or
unknown inventory produces one diagnostic per side, independent of the number of
retained method directions. Removal reporting
continues to follow `diffProtobufFields`: it requires a complete after-side
inventory and descriptor. Observations have `static_tool` evidence and make no
claim about wire compatibility, release versioning, deployed services, or
clients.

Inputs use the normalized inventory types from the field and RPC comparators.
Their existing bounds limit each revision to 1,000 services/messages and 10,000
methods/fields. This adapter caps matched method directions and emitted field
observations at 10,000 each; inputs exceeding either cap are rejected with a
generic limit error. Inventory status diagnostics do not count toward the field
observation cap. Ordering is stable by service, method, direction (request before
response), and the underlying field number; inventory status diagnostics appear
before per-direction diagnostics, in before then after order.
