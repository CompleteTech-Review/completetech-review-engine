# ReleaseGuard protobuf RPC corpus v1

`fixtures/evaluation/rpc-contract-corpus-v1/corpus.json` contains six fictional
decoded service descriptor pairs with literal labels authored independently from
`diffProtobufRpcs` output. The cases cover a retained request type change, a server
streaming direction change, method removal, a harmless method addition, a corrected
revision with no remaining delta, and an incomplete service. `Lookup` is repeated
under billing, catalog, and the incomplete catalog service; labels include fully
qualified service and method identities plus the exact old and new contract values
where applicable. No fixture claims to be a real descriptor or compiled client.

The focused test invokes `diffProtobufRpcs`, requires this exact case ID set, and
matches observations one to one. It scores complete supported diagnostics without
source references separately from source references, and scores harmless additions
in their own group. The supported RPC diagnostics yield 3 true positives, 0 extras,
and 0 misses: precision is 3/3 = 1 and recall is 3/3 = 1. Source references yield
4/4 precision and 4/4 recall. The one addition is matched (1/1 precision and recall).
The incomplete service is counted separately as one unavailable case and excluded
from the supported diagnostic precision and recall. An intentionally wrong method
label yields one extra and one miss, demonstrating that incorrect labels fail.

The existing helper and unit suite already covered normalized RPC comparisons,
including request type changes, stream changes, removals, additions, and incomplete
inputs. This corpus adds the independently labeled cross-service evaluation cases;
it does not claim compiler behavior or client compatibility. The results describe
only this small offline corpus. Companion data, quality floors, CI policy, decoded
inventory extraction, and live evaluation remain outside this change.
