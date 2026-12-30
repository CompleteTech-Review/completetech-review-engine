# Migration integer ranges

`compareMigrationIntegerRanges` compares caller-normalized before and after
column inventories and remains internal to `@ctr/evidence`. It matches exact,
case-sensitive `(schema, table, column)` identities. Integer metadata must state
signedness and one supported width (8, 16, 32 or 64 bits). Endpoints are computed
with `BigInt` and returned as decimal strings so 64-bit values stay exact.

The helper reports `integer-range-loss` when the destination range fails to
contain every value permitted by the prior type. This covers signed-to-unsigned
changes at equal width and narrowing, while safe widening produces no finding.
Renames are caller-provided and never inferred. They must be one-to-one, point to
existing columns, and stay within the same schema and table. Duplicate identities,
malformed metadata, conflicting renames and oversized inputs throw. An incomplete
snapshot makes the comparison inconclusive; an unknown type on a retained column
produces a column-level inconclusive result.

Both inventories and rename lists are limited to 10,000 entries; identifiers are
limited to 256 characters; source references are limited to 100 unique path and
line pairs, with positive safe-integer lines and relative paths of at most 512
characters. Diagnostics sort by original identity, and source references sort by
path and line. Inputs are not mutated, and the helper performs no I/O.

The caller supplies inventory completeness, normalization, rename accuracy and
source relevance. Provenance sets a maximum evidence level of `static_tool`, but
does not establish that a tool ran. The helper does not parse or execute SQL,
inspect stored data, assert that rows were lost, or make a migration safety claim.
It is not integrated with shared exports, manifests, runtime or CI.
