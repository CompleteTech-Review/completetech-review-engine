# Offline protobuf FieldMask paths

`diffProtobufFieldMaskPaths` assesses whether explicitly inventoried protobuf `FieldMask` dot paths still resolve across a schema change. It consumes caller-normalized `before` and `after` inventories keyed by fully qualified message name and proto field name, together with a bounded list of `(rootMessage, path)` entries.

## Semantics

- Fields are resolved by proto field name rather than numeric tag, so a rename breaks a path even when its field number is unchanged.
- Each path is walked segment by segment from a retained root message (present in both `before` and `after`). Recursive message types terminate naturally because only the finite supplied path is traversed.
- Repeated fields are allowed at the terminal position. A formerly singular intermediate message that becomes `repeated`, `scalar`, `enum`, or `map` reports `broken-field-mask-path` at the first newly broken segment (`repeated-intermediate` or `non-message-intermediate`).
- Missing fields on a complete message in a complete inventory report `missing-field`.
- Formerly invalid paths (already failing in `before`) are not reported as newly broken.
- Missing root messages, missing nested descriptors, messages marked `incomplete`, and inventories with `status` of `incomplete` or `unknown` mark the result `inconclusive` and emit corresponding notices rather than false breaks.
- Fully qualified message names keep similar short names in different packages distinct.

## Bounds and validation

Inputs are bounded (`MAX_MESSAGES = 1000`, `MAX_FIELDS = 10000`, `MAX_PATHS = 1000`, `MAX_PATH_SEGMENTS = 32`, `MAX_PATH_LENGTH = 512`, `MAX_TOTAL_SEGMENTS = 10000`). Duplicate message names, duplicate field names or numbers, duplicate `(rootMessage, path)` entries, sparse arrays, malformed identifiers or paths, reserved or out-of-range field numbers, and invalid `messageType` combinations throw `invalid normalized input`. Output order is deterministic by `(rootMessage, path)`.

## Evidence limits

All diagnostics carry `evidenceLevel: 'static_tool'`. This module performs offline static evidence checks only: it does not parse `.proto` files, generate code, invoke `protoc` or `buf`, or prove runtime `FieldMask` behaviour. Authenticated extraction, pinned sandbox execution, and release policy remain owner responsibilities.
