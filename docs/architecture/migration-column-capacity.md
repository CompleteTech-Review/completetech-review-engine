# Migration column capacity

`compareMigrationColumnCapacity` compares caller-normalized, complete inventories
of bounded character columns. It matches exact, case-sensitive schema, table and
column identities, then reports a reduced finite limit only when the normalized
character family and measurement unit are equal. Widening and exact equality are
silent. Byte and character limits, and limits from different families, are
reported as incomparable without conversion.

A null length represents an unknown or unbounded limit. If either side has a null
length and the family and unit are comparable, the comparator emits an
`column-capacity-unknown` diagnostic identifying the side whose limit is unknown.
Different family or unit metadata produces an incomparable diagnostic even when
one or both lengths are unknown. Columns missing from one side are ignored; the
existing migration column comparator owns dropped columns, keys and nullability.

Both inventories must be complete. Incomplete, malformed, duplicate or oversized
input throws. Each inventory is limited to 10,000 columns; identifiers, family
and unit strings are limited to 256 characters; source references are limited to
100 unique path and line pairs, with paths of at most 512 characters and positive
line numbers. Diagnostics are sorted by exact column identity, and each carries
the sorted migration source references. Inputs are not mutated and the helper
performs no I/O.

The caller supplies normalized inventories and migration source locations and is
responsible for their accuracy, completeness and relevance. The helper does not
parse SQL, execute migrations, infer unit conversions, inspect stored values or
claim data loss or migration safety. Provenance sets a maximum evidence level of
`static_tool`; it does not prove a tool ran. This standalone helper is not
integrated into sandbox activation, manifests or UI, so trusted provenance and
live DataGuard execution remain open for the runtime and tool-pack owners.
