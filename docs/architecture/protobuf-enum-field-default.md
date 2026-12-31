# Offline protobuf enum field implicit default evidence

`diffProtobufEnumFieldDefaults` accepts caller-normalized before and after
inventories. Each field carries its qualified message name, number, resolved
qualified enum name, singular or repeated shape, and optional source location.
Each enum carries values in explicit declaration order, preserving aliases.
Retained fields match by qualified message name and field number. A comparison
requires the same referenced enum name on both sides and complete resolved enum
inventories.

For a retained proto3 singular enum field, the first declared enum symbol must
have numeric value zero. A changed first symbol name reports the field location
from the after inventory. This captures reordering of zero-valued aliases and
fans a shared enum change out to every retained field that refers to it. Enum
names are fully qualified, so equal short names in different packages remain
independent. Repeated fields and unrelated enum changes are ignored. Explicit
defaults are outside this evidence.

Missing enum references, incomplete enum data, invalid first values, and
incomplete or unknown inventories make results inconclusive. Inputs are bounded
to 1,000 enums and 10,000 fields or values; malformed normalized data is
rejected. Diagnostics have the `static_tool` evidence ceiling. The module does
not invoke a compiler, establish wire incompatibility, or make compatibility
claims. Callers remain responsible for authenticating extraction and binding
inventories to revisions. Package exports and runtime wiring do not include
this internal evidence module.
