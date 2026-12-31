# Offline protobuf JSON enum consumer fit

`diffProtobufJsonEnumConsumerFit` checks explicit consumer-recorded symbolic
spellings against before and after protobuf enum descriptors. A field is retained
only when its containing message full name and field number match and its fully
qualified enum identity is unchanged. This prevents same-short-name enums in
different packages from colliding and allows one enum to be used by many fields.

For each consumer spelling resolved in the before enum, a removed name produces
`removed-consumer-enum-alias` when the after enum no longer declares it. This is
reported even if another alias still carries the old number: the exact recorded
JSON spelling is no longer accepted. A retained name whose number changes
produces `reassigned-consumer-enum-spelling`. Equal names and numbers remain
accepted regardless of descriptor, value, or consumer inventory order. Removed
fields and fields whose enum identity changes are outside the comparison.

The inputs are caller-normalized decoded identities; this helper does not parse
protobuf descriptors, JSON payloads, or source files, test actual library parsing,
or claim binary wire incompatibility. Names use protobuf identifier syntax,
field numbers use the valid non-reserved protobuf range, enum values use signed
32-bit integers, and source paths are repository-relative. Inventories are
bounded to 10,000 fields, 1,000 enums and 10,000 total enum values; consumer
spellings are bounded to 10,000. Duplicate identities, malformed entries,
sparse arrays, and excess inputs fail with a generic validation error. Unknown
or incomplete inventories and unresolved enum identities make the result
inconclusive and suppress comparison findings that depend on them.

Every diagnostic carries `static_tool` as its evidence ceiling. Callers must
authenticate and bind inventories and consumer observations to their revisions.
The helper performs no I/O, external calls, runtime activation, or package export.
