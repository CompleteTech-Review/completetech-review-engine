# Offline protobuf service removals

`diffProtobufServiceRemovals` compares caller-normalized protobuf service
inventories and emits one `removed-service` diagnostic for each fully qualified
service name present before and absent after. Identity is the exact full name,
so a package rename removes the old identity even when a service with the same
short name exists in another package. An empty service is still a service.
Method additions and removals on a retained service are outside this helper's
output.

Absence is reported only when the head (`after`) inventory has `status:
'complete'`. An incomplete or unknown head inventory produces its inventory
notice and no service removal claims. A non-complete `before` inventory makes
the overall result inconclusive, while explicitly listed services can still be
compared against a complete head inventory. Duplicate fully qualified service
names are invalid. Removed services are ordered by full name after inventory
notices. The method count is the number of normalized methods only when the
service itself is complete; it is `null` for an incomplete service because its
listed methods may be only a partial observation.

Inputs use the service, method, and source-reference shapes and validation
limits of `diffProtobufRpcs`: at most 1,000 services and 10,000 total methods
per inventory. Full names, method names and types, optional `{ file, line }`
source references, and duplicate identities follow those normalized-input
rules. Malformed input is rejected with the generic `invalid normalized input`
error. Only a service-level diagnostic is emitted for a removed service; its
members are not each reported as removed methods.

The helper is internal to `@ctr/evidence` and performs no descriptor parsing,
file access, or tool execution. `static_tool` is an evidence ceiling for
offline normalized data; it does not prove that a parser or `buf` ran and makes
no claim about wire incompatibility. Callers must authenticate and bind both
inventories to the intended revisions. Extraction completeness, import
resolution, `buf` execution, package exports, manifests, and UI integration
remain outside this helper.
