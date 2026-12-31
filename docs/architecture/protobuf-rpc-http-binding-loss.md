# Offline protobuf RPC HTTP binding loss

`diffProtobufRpcHttpBindingLoss` compares caller-decoded HTTP annotations on
normalized protobuf RPC inventories. It matches retained service and method
identities by full service name and method name, and examines a method only when
its request type, response type, and client/server streaming flags are unchanged.

Bindings are matched across the primary and additional binding positions by the
explicit HTTP verb and path template. A match with a different body selector is
reported as `changed-body-selector`; a missing route is `removed-binding` when
the after inventory and service are complete. Both diagnostics include source
locations from the old and new annotations (the new method location identifies
where the removed route could no longer be found). Promotion between primary and
additional positions and ordering changes do not count as losses. An incomplete
or unknown annotation inventory suppresses removal claims; incomplete service
inventories are marked inconclusive as well.

Inputs are caller-normalized synthetic data, validated with the bounds and
identity rules of `diffProtobufRpcs`, plus bounded HTTP verb, path, body selector,
binding count, and source-reference checks. Duplicate verb/path pairs within a
method are rejected. Output is deterministically ordered and every observation
is capped at `static_tool` evidence.

The module does not decode descriptors, execute tools, infer template overlap,
or establish that any gateway is deployed. It remains private: package exports,
tool execution, and runtime wiring are unchanged. Callers remain responsible for
authenticated extraction and binding each inventory to its intended revision.
