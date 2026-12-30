# Offline protobuf field renumbering

`diffProtobufFieldRenumbering` reconciles caller-normalized inventories by the
exact fully qualified message name and retained field name. Each observation
preserves the old and new field numbers, types, and optional source references.
A renumbering is labeled `swap` when both involved number slots are occupied in
both inventories; otherwise it is `renumbered`, including a move into a number
that was unused before. This describes observed occupancy and does not infer
rename intent or explain why a field moved.

Fields whose names changed are not matched, even when their numbers or types
look related. Pure name changes therefore produce no renumbering observation.
Messages are matched by full name, so equal short names in different packages
remain independent. Results are ordered by full message name, old number, and
field name regardless of input order.

Each inventory accepts at most 1,000 unique messages and 10,000 fields. Message
and field names, types, source references, and field numbers follow the
normalized input limits used by `diffProtobufFields`. Duplicate message names,
duplicate field names or numbers in a message, sparse arrays, malformed input,
reserved or out-of-range field numbers, and invalid source references fail with
`invalid normalized input`. Unknown or incomplete inventories and incomplete
retained messages yield an `inconclusive` status with explicit notices;
observations supported by listed retained fields remain visible.

All observations carry `evidenceLevel: 'static_tool'`, an offline evidence
ceiling. The internal helper consumes normalized data only. It does not parse
`.proto` files, execute `buf`, authenticate inventory provenance, infer field
rename intent, or assign release versions. Callers remain responsible for
authenticated extraction and binding inventories to revisions.
