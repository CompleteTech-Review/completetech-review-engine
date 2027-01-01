# Offline protobuf field type reachability

`traceProtobufFieldTypeReachability` correlates `removed-field` and
`changed-field-type` diagnostics from the field delta with a caller-normalized
message reference graph and retained service inventory. Service and message
names are matched exactly as fully qualified names, including package and
nesting, so same-named types in different packages do not collide.

For each retained RPC request and response root that reaches a changed message,
the result includes a deterministic shortest field path from that RPC root to
the changed field. Breadth-first traversal bounds recursive graphs by visiting
each message at most once per root. Edges are ordered by field number, field
name, then target type to break equal-length path ties. Request and response
impacts remain separate, including for client or server streaming methods.
Changes with no observed path are listed under `unreachable` only when both
inventories and the graph are complete. A partial or unknown graph or service
inventory sets result status to `incomplete` and suppresses unreachable claims,
while preserving paths supported by observed references.

The graph declares at most 1,000 message types and 10,000 field references;
the service inventory permits at most 1,000 services and 10,000 methods. A
reference to an undeclared target is retained as an `unresolvedReferences`
observation. Malformed names, duplicate identifiers, duplicate field numbers
within a message, sparse arrays, invalid source references, and out-of-range or
reserved field numbers are rejected with a generic `invalid normalized input`
error. Results use deterministic ordering and `evidenceLevel: 'static_tool'`.

Reachability indicates that a retained RPC contract refers to a changed field;
it does not establish client breakage or prove a runtime test occurred. This
module does not parse protobuf files, resolve imports, invoke tools, generate
code, or alter package exports. Callers remain responsible for authenticated
extraction and binding inventories to revisions.
