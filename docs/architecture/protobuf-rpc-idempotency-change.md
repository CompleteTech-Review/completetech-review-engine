# Protobuf RPC idempotency option changes

`diffProtobufRpcIdempotencyChanges` compares caller-normalized method option
observations against the same retained methods in two protobuf RPC inventories.
Identity is the pair `(fullName, methodName)`, matching the RPC delta comparator;
methods with the same name in different packages remain separate. A signature
change does not change that identity. Removed methods and services are outside
this signal.

The caller supplies explicit `google.protobuf.MethodOptions.idempotency_level`
values: `NO_SIDE_EFFECTS`, `IDEMPOTENT`, or `IDEMPOTENCY_UNKNOWN`. A transition
from either declared guarantee to a weaker level is reported with before and
after source references when supplied. Adding a stronger guarantee is not
reported. An omitted option on a complete descriptor means
`IDEMPOTENCY_UNKNOWN`; an omitted observation in an incomplete or unknown
inventory means the option was not observed and cannot establish a downgrade.
Explicitly observed levels can still be compared in partial inventories.

Inputs are caller-normalized static evidence. The existing RPC comparator
validates inventory identities, names, bounds, and duplicate RPC entries; this
comparator rejects duplicate option identities, observations for methods absent
from the matching RPC inventory, and unrecognized levels. Source references
should point to the option declaration or method descriptor location. Output is
sorted by full method identity and carries `evidenceLevel: 'static_tool'`.

This component does not invoke `protoc`, parse source files, or infer server
behavior, retry safety, or compatibility policy. The caller must extract the
option faithfully, bind both inventories to authenticated revisions, and decide
what a reported loss means for release policy. Internal module only; package
exports, CI ingestion, and UI are unchanged.
