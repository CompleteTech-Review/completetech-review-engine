# Offline protobuf FieldMask identity drift

`diffProtobufFieldMaskIdentityDrift` detects retained protobuf `FieldMask` dot paths that still resolve on both `before` and `after` revisions but now select a different numbered field. It follows the input shape and validation conventions of [`protobuf-field-mask-paths`](protobuf-field-mask-paths.md) while keeping ordinary missing-path diagnostics and descriptor generation separate.

## Semantics

- Each explicit `(rootMessage, path)` entry is walked segment by segment on both revisions, recording the containing message identity (`messageFullName`), field number (`fieldNumber`), and target message (`targetMessage`) for intermediate message hops.
- Recursive message types terminate naturally because only the finite supplied path is traversed.
- Only paths that resolve completely on both revisions are compared for identity drift. Paths with missing fields, non-message intermediates, or repeated intermediates on either revision produce neither `field-mask-identity-drift` nor broken-path diagnostics.
- The first divergent component is reported as `field-mask-identity-drift`:
  - `intermediate-retarget` when an intermediate segment changes its containing message, field number, or target message type (including when two different message types share the same field number).
  - `leaf-renumbering` when all intermediate hops match and the terminal segment changes its containing message or field number (including rename exchanges that preserve path spelling).
- Unchanged numbered paths emit no diagnostics.
- Missing root messages, missing nested descriptors, messages marked `incomplete`, inventories marked `incomplete` or `unknown`, and resolved fields missing a `number` mark the result `inconclusive` and emit corresponding notices.

## Bounds and validation

Inputs are bounded (`MAX_MESSAGES = 1000`, `MAX_FIELDS = 10000`, `MAX_PATHS = 1000`, `MAX_PATH_SEGMENTS = 32`, `MAX_PATH_LENGTH = 512`, `MAX_TOTAL_SEGMENTS = 10000`). Duplicate message names, duplicate field names or numbers, duplicate `(rootMessage, path)` entries, sparse arrays, malformed identifiers or paths, reserved or out-of-range field numbers, and invalid `messageType` combinations throw `invalid normalized input`. Output ordering is deterministic by `(rootMessage, path)`.

## Evidence limits

All diagnostics carry `evidenceLevel: 'static_tool'`. This module performs offline static evidence checks only: it does not parse `.proto` files, generate descriptors, invoke `protoc` or `buf`, export public package entry points, or prove runtime `FieldMask` behaviour. Authenticated extraction, pinned sandbox execution, and release policy remain owner responsibilities.
