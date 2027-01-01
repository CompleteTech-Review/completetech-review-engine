# Offline protobuf RPC message type loss

`diffProtobufRpcTypeLoss` compares caller-normalized service/method inventories
and local message inventories for two revisions. It considers only RPCs retained
under the exact qualified service and method identity, and only request or
response references whose fully qualified type name is unchanged. Each direction
is an independent observation, so one missing type used in both directions (or
by multiple RPCs) produces an observation for each use.

When the `after` message inventory is complete, absent unchanged references are
classified as `removed-message-type` when the type existed in the complete
`before` local inventory, `pre-existing-missing-message-type` when it did not,
and `unresolved-external-import` when the caller lists it in either revision's
`externalTypes`. External references are caller-identified qualified names; this
helper does not resolve imports. Incomplete head coverage suppresses absence
claims. Changed RPC signatures and removed RPCs are left to the existing RPC
delta comparator and do not create type-loss observations.

Inputs use the service/method and message/field validation rules and limits of
`protobuf-rpc-delta.ts` and `protobuf-field-delta.ts`: at most 1,000 services,
10,000 methods, 1,000 messages, and 10,000 fields per inventory. `externalTypes`
allows up to 10,000 unique qualified names, each at most 256 characters. Duplicate
service, method, message, or external identities and malformed normalized input
are rejected with `invalid normalized input`. Results are sorted by qualified
service, method, direction, and message type.

The helper is internal and deterministic. It performs no file or tool calls and
uses synthetic normalized data only. `static_tool` is an evidence ceiling, not
proof of descriptor extraction or import resolution. Callers must authenticate
and bind inventories to revisions; completeness and external import identity
remain caller responsibilities. It does not change RPC signature comparison,
package exports, sandbox execution, or release policy.
