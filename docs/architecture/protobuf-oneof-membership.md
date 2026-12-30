# Offline protobuf oneof membership

`diffProtobufOneofMembership` compares caller-normalized protobuf message inventories. It matches messages by fully qualified name and fields by number, and only compares a retained field when its declared type is unchanged. An explicit `oneof` group name identifies membership in the normalized input; the comparator compares each group's field-number set, not its name. Renaming a group or reordering fields therefore produces no diagnostic.

When a retained field's group set changes, the comparator emits `changed-oneof-membership` with that field's before and after peers, optional source references, and `evidenceLevel: 'static_tool'`. Joining, splitting, moving, or entering/leaving a group is reported for each affected retained field. Fields added or removed are outside this comparison.

Proto3 optional synthetic groups are excluded when their fields set `syntheticOptionalOneof: true`. Duplicate field numbers or malformed normalized descriptors fail with `invalid normalized input`. Inputs allow at most 1,000 messages and 10,000 fields per inventory. Unknown or incomplete inventories, incomplete messages, and unresolved fields produce uncertainty evidence and an `inconclusive` result; membership comparisons for a message are suppressed when either side is incomplete or either side contains unresolved fields.

This module consumes normalized data only. It does not parse `.proto` files, resolve imports, run a compiler, inspect reserved numbers, or make a compatibility verdict. Callers remain responsible for authenticated extraction and binding inventories to the intended revisions.
