# Protobuf RPC streaming consumers

`diffProtobufRpcStreamingConsumers` joins a caller supplied inventory of generated
client call sites to the before and after service inventories used by
`diffProtobufRpcs`. Service and method identity is the exact pair
`(fullName, methodName)`. A site is bound only when its recorded request and
response message types agree with the retained after-side method. A mismatch is
reported as `stale-descriptor-binding` and is not used to claim compatibility.

For bound call sites, client streaming describes request cardinality and server
streaming describes response cardinality. A disagreement with the retained
method produces a request or response cardinality diagnostic, carrying both
the call-site source and, when supplied, the method source. Multiple sites are
reported independently, including sites in the same file. Methods with a
streaming change and no bound site produce `uncovered-method`; an incomplete or
unknown consumer inventory is separately represented and makes the result
inconclusive. `uncovered-method` means the supplied inventory did not establish
a bound consumer, not that no consumer exists.

The adapter reuses the RPC comparator for descriptor validation and method
changes. Its evidence is capped at `static_tool`: it does not generate clients,
parse source or descriptors, execute RPCs, or prove a consumer inventory is
complete. Callers must authenticate and bind both descriptor inventories and
the consumer inventory to the intended revisions. Consumer sites must include
the method's full service name, method name, message types, streaming flags,
and source location. No package export or runtime integration is added.
