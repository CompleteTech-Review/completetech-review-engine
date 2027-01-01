# Offline protobuf enum name reservation loss

`diffProtobufEnumNameReservationLoss` compares caller-normalized before and
after inventories for retained protobuf enums. It reports each reserved
symbolic name removed from the retained enum when that name is still absent
from the after revision. Releasing a name reservation makes the identifier
available for future declarations, so later reuse can change text formats,
configuration values, logs, and other consumers that identify values by name
even when the numeric wire value is unchanged.

Identity is the exact fully qualified enum name, including its package and
nesting. Matching reserved names is case-sensitive and independent of reserved
number ranges. Name and value ordering has no effect. Removed enums are outside
this retained-enum comparison. An enum with a name declared in `reservedNames`
and in its values within the same revision is contradictory input and is
rejected. Duplicate fully qualified enum identities are reported as
`duplicate-enum-identity` and make the result inconclusive. Incomplete or
unknown inventories and incomplete retained enums also make the result
inconclusive and suppress dependent loss claims.

Inputs are bounded to 1,000 enums and 10,000 total enum values and reserved
names per inventory. Names follow protobuf identifier syntax, numbers are
signed 32-bit integers, and optional source references use repository-relative
`{ file, line }` locations. Malformed normalized input is rejected with a
generic error. Findings carry enum source locations from both revisions when
provided and use `static_tool` as an offline evidence ceiling.

The existing enum reservation checker remains responsible for detecting
actual name reuse. This comparator does not parse `.proto` files, run `protoc`
or `buf`, inspect message field reservations, or make binary compatibility
claims. Callers must authenticate and bind inventories to the intended
revisions; extraction completeness and live tool execution remain unproven.
