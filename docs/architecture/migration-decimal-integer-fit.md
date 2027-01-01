# Migration decimal integer fit

`compareMigrationDecimalIntegerFit` covers retained column transitions from an
explicit signed or unsigned integer width to a fixed decimal with nonnegative
scale, filling the gap between `compareMigrationIntegerRanges` and
`compareMigrationDecimalCapacity`. It remains internal to `@ctr/evidence` and
is not wired into package exports, manifests, runtime or CI.

The helper matches exact, case-sensitive `(schema, table, column)` identities
across both inventories and inspects only retained columns. Columns present on
only one side are ignored.

For each retained column with complete metadata:

- Integer endpoints are computed with `BigInt` for explicit widths of 8, 16, 32
  or 64 bits (signed or unsigned).
- Destination whole-digit capacity is computed as `integralDigits = precision - scale`,
  where `precision` is a positive safe integer and `scale` is a nonnegative safe
  integer no greater than `precision`.
- Because the largest supported integer endpoint (unsigned 64-bit maximum,
  `18446744073709551615`) has 20 decimal digits, any destination with at least
  20 whole digits fits without computing `10n ** BigInt(integralDigits)`.
- When `integralDigits < 20`, the helper computes the exact symmetric range
  `[-(10^integralDigits - 1), 10^integralDigits - 1]` (or `[0, 0]` when
  `integralDigits === 0`) and emits `integer-to-decimal-range-loss` if either
  integer endpoint falls outside that range.

## Completeness and determinism

If either inventory has `complete: false`, the comparison emits no diagnostics
and reports a snapshot-level `inconclusive` entry with reason
`incomplete-inventory`. If a retained column has `type: 'unknown'` on either
side, no diagnostic is emitted for that column and an `inconclusive` entry with
reason `uncertain-column-type` is recorded.

Each inventory is limited to 10,000 columns; schema, table and column
identifiers are limited to 256 characters without ASCII control characters;
source references are limited to 100 unique path and line pairs, with relative
paths of at most 512 characters matching `[A-Za-z0-9_./-]+` (no empty, `.` or
`..` segments) and positive safe integer lines. Duplicate identities, invalid
metadata, malformed sources and oversized inputs throw. Diagnostics and
inconclusive entries sort by exact column identity, and source references sort
by path and line. Inputs are not mutated and the helper performs no I/O.

## Scope and evidence ceiling

The caller supplies normalized inventories, completeness flags and migration
source references. Conversion policy, default values, row data, SQL parsing and
database execution are out of scope. Provenance sets a maximum evidence level
of `static_tool`; it does not establish that any tool ran.
