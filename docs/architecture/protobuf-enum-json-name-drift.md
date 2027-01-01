# Offline protobuf enum JSON name drift

`diffProtobufEnumJsonNameDrift` detects a retained protobuf enum number whose
canonical symbolic JSON output changes because the first declared value was
renamed, even though the numeric wire value is unchanged. It builds on the
conventions in `diffProtobufEnums` and `diffProtobufEnumAliasOrder`.

## Supported subset and separation from other changes

The comparator requires caller-normalized inventories from two revisions and a
caller-confirmed `jsonSerialization` mode (`'symbolic' | 'numeric' | 'unknown'`).
Retained enums are matched by exact `fullName` (preserving packages and nesting
so identical short names in different packages never collide) and signed 32-bit
`number` (`-2147483648..2147483647`, with `-0` normalized to `0`).

When `jsonSerialization` is `'symbolic'`, an enum is compared only when:

- Both `before` and `after` inventories have `status: 'complete'` and neither
  enum has `incomplete: true`.
- Both sides declare `orderStatus: 'source_order'` with unique non-negative
  integer `declarationOrder` values on every entry.

For each retained number, the canonical symbolic name on each side is the entry
with the lowest `declarationOrder`. The comparator emits
`canonical-json-name-renamed` (with `beforeCanonicalName`, `afterCanonicalName`,
optional `beforeSource` and `afterSource`, `wireCompatible: true`, and
`evidenceLevel: 'static_tool'`) only when:

- `beforeCanonical.name !== afterCanonical.name`,
- `beforeCanonical.name` no longer exists anywhere in the `after` enum, and
- `afterCanonical.name` did not already exist anywhere in the `before` enum.

This cleanly separates canonical rename from:

- **Noncanonical alias rename**: the first declared name is unchanged, so no
  diagnostic is emitted.
- **Alias-only reordering**: both names exist on both sides with unchanged
  membership; handled by `diffProtobufEnumAliasOrder`.
- **Alias promotion by removal**: the old first alias was removed and a
  pre-existing secondary alias became first.
- **Number removal and newly introduced numbers**: numbers present on only one
  side are ignored; handled by `diffProtobufEnums`.
- **Reassignment and number reuse**: the old name moved to another number on
  `after` or the new name existed on another number on `before`; handled by
  `diffProtobufEnums`.

When `jsonSerialization` is `'numeric'`, symbolic name renames do not alter JSON
output, so rename diagnostics are suppressed. When `jsonSerialization` is
`'unknown'`, the result sets `status: 'inconclusive'` and emits
`json-serialization-unconfirmed`. Missing declaration order
(`orderStatus: 'unavailable'`) or incomplete/unknown inventories or enums set
`status: 'inconclusive'` and emit `declaration-order-unavailable`,
`incomplete-enum`, `inventory-incomplete`, or `inventory-unknown`.

## Validation and limits

Inputs are bounded (`1,000` unique enums and `10,000` total values per
inventory). Malformed inputs—including invalid `jsonSerialization`, missing or
inconsistent `declarationOrder`, backward `source.line` order within a file,
duplicate enum or value names, sparse arrays, out-of-range numbers, and invalid
source paths (including `..`)—throw a generic `invalid normalized input` error
without echoing input values. Diagnostics are deterministically ordered.

All observations carry `evidenceLevel: 'static_tool'` as an offline ceiling.
The comparator makes no assumptions about downstream parser behavior (such as
whether parsers accept unknown names, numeric fallbacks, or aliases). It does
not parse `.proto` files, run `buf` or `protoc`, verify descriptor provenance,
or change package exports, manifests, CI ingestion, or release policy.
