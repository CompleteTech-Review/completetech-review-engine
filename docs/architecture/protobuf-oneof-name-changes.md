# Offline protobuf oneof name changes

`diffProtobufOneofNames` consumes the normalized inventories defined by the protobuf oneof membership comparator. Within a fully qualified message, it identifies each explicit group by its complete, sorted set of stable field numbers. It compares group names only when that exact set exists on both sides and every member retains the same field name and declared type. This reports a source-surface rename even when two group names are swapped between unchanged groups, without confusing names with group identity.

A rename observation includes the fully qualified message name, both group names, the complete field-number set, ordered source references for available member fields on each side, and `evidenceLevel: 'static_tool'`. Reordering does not matter. Split and merged groups do not match; groups with changed retained field identities do not produce a rename observation. Compiler-generated proto3 optional wrappers are excluded.

Unknown or incomplete inventories, incomplete messages, or unresolved membership produce an `inconclusive` result and suppress observations for the affected message. Duplicate field numbers and malformed normalized inventories are rejected using the membership validator. The comparator does not parse source, invoke compilers, or assert wire compatibility.
