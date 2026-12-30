# Offline protobuf reserved field names

`diffProtobufReservedNames` compares caller-normalized inventories for two revisions by fully qualified message name. For each retained message, it detects three conditions using exact protobuf field names:

- `reused-reserved-field-name`: a head field declares a name listed in the base message's `reservedNames`, even when the new field number differs.
- `lost-reserved-field-name`: a base reserved name is dropped from the head message's `reservedNames` without being reused as a head field (only reported when the head inventory and message are complete).
- `removed-field-name-unreserved`: a base field name is no longer present as a head field and is not listed in the head message's `reservedNames` (only reported when the head inventory and message are complete).

A field rename whose old name is added to the head message's `reservedNames` produces no finding. Number reservations and JSON naming changes (`json_name` or camelCase conversion) are kept separate: this helper compares exact protobuf field names only and does not replace `diffProtobufNumberReservations` or assess wire corruption, JSON mapping, or release version policy.

Diagnostics are emitted in deterministic order regardless of input ordering: inventory notices (`before`, then `after`), then retained messages sorted by ASCII `fullName`, each with message incompleteness notices (`before`, then `after`), `reused-reserved-field-name` findings sorted by `fieldName` and `fieldNumber`, `lost-reserved-field-name` findings sorted by `fieldName`, and `removed-field-name-unreserved` findings sorted by `fieldName` and `fieldNumber`. Source coordinates (`file` and `line`) are preserved when provided.

Each inventory accepts at most 1,000 unique messages, 10,000 fields, and 10,000 reserved names. Fully qualified message names are limited to 256 characters, field and reserved names must match protobuf identifier rules up to 128 characters, source paths are limited to 512 characters, and source lines must be positive safe integers. Field numbers must be safe integers from 1 through 536,870,911 outside protobuf's implementation-reserved range (`19000..19999`). Duplicate messages, duplicate reserved names, duplicate field names or numbers, a field name that is also reserved in the same message revision, sparse arrays, and invalid source coordinates fail with `invalid normalized input`.

Inventory or retained-message incompleteness produces an `inconclusive` result with a notice. Omitted reservations or fields on an incomplete head inventory or message do not produce false `lost-reserved-field-name` or `removed-field-name-unreserved` findings, while `reused-reserved-field-name` findings supported by the supplied data remain visible.

Every notice and finding carries `evidenceLevel: 'static_tool'` as an offline evidence ceiling. This helper consumes caller-normalized data only: it does not parse `.proto` files, run `protoc` or `buf`, authenticate inventories, or prove that a tool ran. Callers remain responsible for authenticated extraction and binding both inventories to the intended revisions.

The module is internal to `@ctr/evidence`; it is not added to the package's shared exports, sandbox execution, manifests, or UI.
