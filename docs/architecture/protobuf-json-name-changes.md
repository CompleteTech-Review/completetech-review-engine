# Offline protobuf JSON name changes

`diffProtobufJsonNameChanges` compares caller-normalized protobuf message
inventories from two revisions. It matches messages by exact fully qualified
name and fields by `(fullName, fieldNumber)`, so equal numbers in unrelated
messages do not collide. Every field needs its caller-resolved effective JSON
name, including the effect of any explicit `json_name` override.

A retained field produces a `changed-json-name` diagnostic when its effective
JSON name changes. The diagnostic includes the protobuf field names, both JSON
names, the field number, available source locations, and
`evidenceLevel: 'static_tool'`. A changed protobuf field name alone is not
reported when an explicit override preserves the effective JSON name. Fields
added or removed between revisions are outside this helper's output.

Unknown or incomplete inventories, incomplete messages, missing effective JSON
names, duplicate field numbers, and duplicate effective JSON keys make the
result inconclusive. The affected message is not compared when its field
identity or JSON keys are ambiguous. Duplicate message names, sparse arrays,
malformed names, invalid field numbers, invalid source references, and inputs
over 1,000 messages or 10,000 fields are rejected with the generic
`invalid normalized input` error.

Output is deterministic by fully qualified message name, diagnostic code, and
field number. Inputs are not mutated, and extra properties are ignored. The
helper is internal to `@ctr/evidence` and performs no file or tool calls; its
static evidence level describes the ceiling of this offline comparison. It
does not parse descriptors, determine effective JSON names, assess field
removal, or evaluate wire compatibility. Callers must authenticate and bind
complete inventories to the intended revisions.
