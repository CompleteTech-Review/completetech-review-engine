# Offline protobuf effective JSON field names

`diffProtobufJsonFieldNames` compares caller-normalized descriptor inventories
from two revisions. It identifies a retained field by its exact fully qualified
message name and field number. The caller supplies each field's effective JSON
name after applying the descriptor's explicit `json_name` override. A changed
effective name produces a `changed-json-name` diagnostic containing the
protobuf names, old and new JSON names, available source references, and
`evidenceLevel: 'static_tool'`.

A protobuf field rename with an unchanged effective JSON name is not reported.
Equal field numbers in different messages remain independent. New and removed
fields are outside the comparison, and JSON name changes are separate from
enum aliases and binary type changes. The helper does not run `protoc`, parse
source files, resolve effective names, or make blanket wire compatibility
claims.

Unknown or incomplete inventories, incomplete retained messages, missing
effective names, duplicate field numbers, and ambiguous JSON names make the
result inconclusive. Ambiguous messages are not compared. Duplicate message
identities and malformed or oversized inputs are rejected. Inputs are limited
to 1,000 messages and 10,000 fields per inventory; names, JSON names, and
source references also have fixed length and format limits. Diagnostics are
limited to 64,002 entries and sorted so reordering input messages or fields
does not change the result.

Every result is caller-normalized offline evidence at the `static_tool`
evidence level. The caller must authenticate extraction and bind each
inventory to the intended revision. The focused test command is
`pnpm --filter @ctr/evidence exec vitest run test/protobuf-json-field-names.test.ts --maxWorkers=1`.
