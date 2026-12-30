# Offline protobuf RPC delta

`diffProtobufRpcs` compares caller-normalized protobuf service inventories from
two revisions. It matches retained services by exact fully qualified service
name (without a leading dot) and matches methods by `(fullName, methodName)` so
identical service and method names across packages never collide.

On retained services:

- A method present in `before` and absent in `after` is reported as
  `removed-method` when the `after` inventory and service are complete.
- A method present on both sides with a different `requestType` is reported as
  `changed-request-type`, even when the inventory is incomplete.
- A method present on both sides with a different `responseType` is reported as
  `changed-response-type`, even when the inventory is incomplete.
- A method present on both sides with a changed `clientStreaming` or
  `serverStreaming` flag (defaulting to `false` when omitted) is reported as
  `changed-client-streaming` or `changed-server-streaming`, respectively.
- A method added in `after` is recorded under `additions` when the `before`
  inventory and service are complete.

Unknown or incomplete inventories are represented explicitly via
`status: 'unknown' | 'incomplete'` (or per-service `incomplete: true`). The
result sets top-level `status: 'inconclusive'`, emits `inventory-unknown`,
`inventory-incomplete`, or `incomplete-service` diagnostics, and suppresses
removals or additions that depend on the missing side.

Each revision permits at most 1,000 unique services and 10,000 total methods.
Duplicate service names, duplicate or conflicting method names within a service,
sparse arrays, non-boolean streaming flags, malformed names or message types,
and invalid source references are rejected with a generic
`invalid normalized input` error that does not echo input values. Output
ordering is deterministic (services by `fullName`, methods by `name`), extra
input properties are ignored, inputs are not mutated, and optional supplied
`source` references (`{ file, line }`) are copied onto observations.

All observations carry `evidenceLevel: 'static_tool'` as an offline ceiling, not
proof that `buf` or any runtime check executed. This module does not execute
`buf`, parse `.proto` files, assign release versions, or conclude that a release
is semantically compatible. It remains internal and offline; sandbox execution,
package exports, manifests, CI ingestion, and UI are unchanged. Owners must
supply authenticated extraction, pinned sandbox execution, and release policy
decisions.
