# Protobuf oneof case loss on RPC requests

`diffProtobufOneofCaseLoss` reports which retained RPCs lose declared request
choices through field deletion. It accepts before and after
[service inventories](protobuf-rpc-delta.md) and
[message inventories with explicit oneof membership](protobuf-oneof-membership.md).
Callers supply normalized descriptors and bind them to the intended revisions.

The comparator takes request deletions from
[`diffProtobufRpcFieldImpact`](protobuf-rpc-field-impact.md). The fully qualified
service name, method name and fully qualified direct request type must match
across revisions. It looks up each deleted number in the original request.
Only explicit oneof members count. Ordinary fields, synthetic optional wrappers,
response references and messages reached through request fields are excluded.
A change to the reply does not hide a loss on an unchanged request type.

Each affected RPC gets one observation. Within it, each affected oneof lists
the deleted case names and numbers. Loss is `complete` if all original case
numbers were deleted and `partial` if any survived. For example, deleting 2
from a group containing 2 and 10 gives a partial loss even if 10 moved to a
different group. A retained number never counts as deleted, including after
a rename or type change. New numbers cannot restore an original case.

Observations are ordered by service and method, groups by original name and
cases by numeric field number. Supplied file and line references identify the
service, method and request message on each side and each deleted field in
the original declaration.

## Limits

Unknown or incomplete inventories make the result `inconclusive` and suppress
loss claims. Incomplete retained services, missing or incomplete request
descriptors and unresolved membership suppress the affected comparisons.
Diagnostics identify the side. Independent requests can still produce evidence.
A missing reply descriptor has no bearing on the request.

Each revision allows 1,000 services and 1,000 messages, with at most 10,000
methods and 10,000 fields. The RPC field comparator limits matched requests
and field impacts to 10,000 each before grouping. Response directions are
excluded from this budget. Invalid normalized data and limit violations raise
generic errors.

This internal, offline comparison measures declared surface loss only.
`static_tool` is the evidence ceiling. It runs no compiler, code generator,
client or service and makes no claim about generated APIs, wire compatibility,
deployed behavior or whether to block a release.
