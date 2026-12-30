# Offline protobuf field delta

`diffProtobufFields` compares caller-normalized protobuf message inventories from
two revisions. It matches retained messages by exact fully qualified message name
(without a leading dot, preserving nesting such as `acme.v1.Order.LineItem`) and
matches fields by `(fullName, fieldNumber)` so identical numbers across packages
or messages never collide.

On retained messages:

- A field number present in `before` and absent in `after` is reported as
  `removed-field` when the `after` inventory and message are complete.
- A field number present on both sides with a different declared `type` is
  reported as `changed-field-type` (covering field number reuse with a changed
  type), even when the inventory is incomplete or the field was also renamed.
- A field number present on both sides with the same declared `type` and a
  different `name` is recorded under `renames` with `wireIncompatible: false`.
  Name changes alone are not emitted in `diagnostics` as proof of wire
  incompatibility.
- A field number added in `after` is recorded under `additions` when the `before`
  inventory and message are complete.

Unknown or incomplete inventories are represented explicitly via
`status: 'unknown' | 'incomplete'` (or per-message `incomplete: true`). The
result sets top-level `status: 'inconclusive'`, emits `inventory-unknown`,
`inventory-incomplete`, or `incomplete-message` diagnostics, and suppresses
removals or additions that depend on the missing side.

Each revision permits at most 1,000 unique messages and 10,000 total fields.
Duplicate message names, duplicate or conflicting field numbers within a message,
sparse arrays, reserved field numbers (`19000..19999`), out-of-range field
numbers, malformed names or types, and invalid source references are rejected with
a generic `invalid normalized input` error that does not echo input values. Output
ordering is deterministic (messages by `fullName`, fields by `number`), extra
input properties are ignored, inputs are not mutated, and optional supplied
`source` references (`{ file, line }`) are copied onto observations.

All observations carry `evidenceLevel: 'static_tool'` as an offline ceiling, not
proof that `buf` or any runtime check executed. This module does not execute
`buf`, resolve imports, parse `.proto` files, or assign release versions. It
remains internal and offline; sandbox activation, package exports, manifests, CI
ingestion, and UI are unchanged. Owners must supply authenticated extraction,
pinned sandbox execution, and release policy decisions.
