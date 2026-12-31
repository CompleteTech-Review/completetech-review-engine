# Offline protobuf enum presence comparison

`diffProtobufEnumPresence` compares caller-normalized enum field inventories and
separate enum type identity inventories. A retained field is identified by its
fully qualified containing message and field number; the enum's fully qualified
type identity must also match on both sides. A type change and a removed field
are outside this comparison and do not produce a presence-loss claim. One enum
type can be referenced by fields in multiple messages.

For resolved, singular enum fields, the helper projects syntax, oneof role,
field identity, and source locations into the existing
`diffProtobufFieldPresence` comparison. Proto2 enum fields and enum fields in a
real or synthetic optional oneof have explicit presence. An ordinary proto3
enum field has implicit presence. Repeated fields are excluded. Enum type
inventories contain only fully qualified type identities and completeness; enum
value additions, removals, number changes, reuse, and reservations remain the
responsibility of their existing comparisons.

Unknown or incomplete enum inventories, incomplete enum definitions, unresolved
enum identities, unavailable syntax, unknown oneof roles, and incomplete field
inventories make the result inconclusive where they limit the comparison. The
helper does not infer a type from a short name or treat absent enum metadata as
proof of a field type change. Duplicate identities, duplicate field numbers,
malformed names, invalid field numbers, and malformed source locations are
rejected. Results are deterministic when descriptor arrays are reordered.

Observations carry `evidenceLevel: 'static_tool'`, an evidence ceiling for
caller-normalized offline data. This helper does not compile descriptors, parse
`.proto` files, resolve imports, run `protoc` or `buf`, authenticate source
inventories, prove that a tool ran, or establish wire compatibility. Callers
remain responsible for authenticated extraction and revision binding; the
impact on actual generated callers remains unproven.
