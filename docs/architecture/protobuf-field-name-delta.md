# Offline protobuf field name delta

`diffProtobufFieldNames` compares caller-normalized inventories and matches
retained messages by exact fully qualified name, then fields by number within
each message. It reports source-level renames, effective JSON-name changes, and
wire-type changes as separate observations. A source rename with a stable
explicit JSON alias therefore reports only the source rename. Fields whose
numbers changed are not paired or inferred to be renames.

Inputs provide each field's declared source `name`, effective descriptor
`jsonName`, and normalized `wireType`, plus optional `{ file, line }` locations.
The caller is responsible for extraction and for correctly supplying the
effective JSON name (including protobuf's default when there is no explicit
`json_name`). The comparison does not parse `.proto` files, resolve imports, or
derive JSON names. It accepts at most 1,000 messages and 10,000 fields per
inventory. Malformed or oversized normalized input is rejected with a generic
error.

An inventory marked incomplete or unknown, an incomplete retained message, or
duplicate field numbers makes the result inconclusive. No changes are emitted
for any retained message when either inventory is incomplete/unknown, or for a
message marked incomplete or ambiguous. Duplicate field numbers are represented
as `ambiguous-message` diagnostics instead of choosing one observation. Output
is ordered by message, field number, then source-name, JSON-name, and wire-type
change; input objects are not modified.

Observations carry `evidenceLevel: 'static_tool'` as a ceiling for this offline
comparison. It does not prove a tool ran, infer wire incompatibility, make a
release recommendation, or assign release versions. It remains internal: no
shared exports, tool execution, CI integration, or release policy is added.
