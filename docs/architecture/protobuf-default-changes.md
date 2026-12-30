# Offline protobuf explicit default changes

`diffProtobufDefaultChanges` compares caller-normalized message inventories and
matches retained fields by `(fullName, fieldNumber)`. A field rename therefore
keeps the comparison identity. Results carry the `static_tool` evidence ceiling;
the function does not parse `.proto` files, invoke `buf`, generate code, or
establish that a tool ran.

The comparison considers only fields declared optional in proto2 on both sides
with the same supported scalar type. It reports an explicit default declaration
being added, removed, or changed and includes any supplied declaration source
locations. `effectiveValueChange` compares those declarations against the
implicit protobuf scalar default when that value is known: empty string, `false`,
or integer zero. Thus adding an explicit `0` can be a declaration change with no
effective value change. Integer defaults are normalized as exact decimal
integers and checked against the declared type's range; booleans use JSON
booleans, and strings are already-normalized values.

Proto3 fields, non-optional fields, type changes, unsupported scalar types or
encodings, and invalid default values are inconclusive. Enum defaults are not
compared, so implicit enum ordering is outside the result. Incomplete or unknown
inventories and incomplete retained messages also make the result inconclusive.
Only fields observed on both sides are compared; a missing message or field does
not produce a default-change claim. The input is limited to 1,000 messages,
10,000 fields, 256-character fully qualified names, 256-character types, and
4,096-character normalized string defaults. Field numbers and source paths are
validated, duplicate identities are rejected, and output ordering is stable.

The caller remains responsible for authenticating descriptor extraction and
binding each inventory to the intended revisions. This module supplies no
release policy, compatibility conclusion, CI ingestion, package export, or UI
integration. No `buf` or code generation execution is claimed.
