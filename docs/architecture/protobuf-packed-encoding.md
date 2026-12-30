# Offline protobuf effective packed encoding comparison

`diffProtobufPackedEncoding` compares complete caller-normalized inventories of
protobuf messages. It matches fields by fully qualified message name and field
number, so nested message identities and reordered input remain deterministic.
Each field must carry explicit `effectivePacking` metadata (`packed`,
`unpacked`, or `unknown`). The caller resolves syntax defaults before input:
proto2 repeated packable fields default to unpacked and proto3 repeated packable
fields default to packed. An explicit option equivalent to that effective
default therefore compares equal to an inherited default.

The comparator reports `changed-effective-packing` when a retained repeated
packable scalar or enum has known, different effective settings and the field's
kind and declared type are unchanged. Both directions are reported with source
references when supplied. Strings, bytes, messages, singular fields, maps, and
fields whose declared type changed are excluded. Unknown effective settings on
otherwise comparable fields produce `effective-packing-unknown` notices and an
inconclusive result. Incomplete inventory and retained-message metadata also
make the result inconclusive while preserving supported observations.

Inputs accept at most 1,000 messages and 10,000 fields. Duplicate message names
or field numbers, malformed names or types, missing effective packing
information, invalid source references, sparse arrays, reserved or out-of-range
field numbers, and oversized inventories fail with `invalid normalized input`.
Output ordering is stable by full message name, field number, then side for
unknown-setting notices.

Observations carry `evidenceLevel: 'static_tool'`; they describe a representation
change and do not claim wire incompatibility. This helper consumes normalized
data only. It does not read descriptor files, parse `.proto` sources, invoke
`buf`, authenticate inventories, or prove that a tool ran. Callers remain
responsible for resolving syntax defaults, binding inventories to revisions,
and providing source coordinates.
