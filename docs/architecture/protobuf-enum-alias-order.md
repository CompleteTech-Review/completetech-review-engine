# Offline protobuf enum alias order

`diffProtobufEnumAliasOrder` detects when the first declared symbolic name for a
protobuf enum number changes even though the alias membership for that number is
identical. Existing name and number comparisons such as `diffProtobufEnums`
treat enum values as an unordered set keyed by `(fullName, valueName)` and
cannot distinguish a declaration reorder from identical membership.

## Relevance to name-based serialization

Protobuf binary encoding transmits enum values as integers, so reordering two
aliases that share the same number is wire-compatible on the binary wire
(`wireCompatible: true`). However, name-based encodings and diagnostics—such as
ProtoJSON serialization, textproto output, logging, and generated helpers that
resolve a number to its canonical name—select the first declared name for a
numeric value. Swapping the first two aliases changes the serialized string
output without altering numeric wire compatibility.

## Comparison contract

The comparator requires caller-normalized inventories from two revisions and
matches retained enums by exact `fullName` (preserving packages and nesting) and
signed 32-bit `number` (`-2147483648..2147483647`, with `-0` normalized to `0`).
An enum is compared only when:

- Both `before` and `after` inventories have `status: 'complete'` and neither
  enum has `incomplete: true`.
- Both sides declare `orderStatus: 'source_order'` with explicit, unique
  non-negative integer `declarationOrder` values on every entry.
- Both sides confirm alias support with `allowAlias: true`.

For each shared number with at least two aliases and unchanged name membership:

- If the first declared name changes, the comparator emits
  `preferred-alias-name-changed` with `beforePreferredName`,
  `afterPreferredName`, the sorted `aliases` list, optional `beforeSource` and
  `afterSource` references, `wireCompatible: true`, and
  `evidenceLevel: 'static_tool'`.
- If only secondary aliases are reordered, no diagnostic is emitted.
- If an alias is added or removed (membership changed), no reorder diagnostic is
  emitted; membership changes are handled by `diffProtobufEnums`.

When declaration order is marked `orderStatus: 'unavailable'`, or an inventory
or enum is incomplete or unknown, the result sets `status: 'inconclusive'` and
emits `declaration-order-unavailable`, `incomplete-enum`, `inventory-incomplete`,
or `inventory-unknown`.

## Validation and limits

Inconsistent order evidence and malformed inputs throw a generic
`invalid normalized input` error without echoing input values. Rejected cases
include missing or invalid `orderStatus`, missing `declarationOrder` under
`source_order`, supplied `declarationOrder` under `unavailable`, duplicate or
negative or non-integer `declarationOrder`, and `source.line` values that move
backward for increasing `declarationOrder` within the same file. Duplicate enum
or value names, sparse arrays, out-of-range numbers, and invalid source paths
(including `..`) are also rejected.

All observations carry `evidenceLevel: 'static_tool'` as an offline ceiling.
This module does not parse `.proto` files, invoke `buf` or `protoc`, verify
descriptor provenance, or inspect generated code or runtime serializers. It
does not change generated code, package exports, manifests, CI ingestion, or
release policy.
