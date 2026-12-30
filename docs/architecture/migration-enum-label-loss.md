# Migration enum label loss

`compareMigrationEnumLabels` compares caller supplied, complete before and after
inventories of named database enum types. It matches a type by its exact,
case-sensitive schema and type names, then reports labels declared before and
absent after for types present in both inventories. Label identity is
case-sensitive; additions and reordered labels produce no diagnostics. A type
that disappears entirely is not reported. Diagnostics are sorted by schema, type
and label, and carry the sorted migration source references and validator
provenance.

Both inventories must be complete. Incomplete, malformed, duplicate or oversized
input throws rather than returning a clean comparison. Each inventory is limited
to 10,000 enum types and 10,000 total labels; identities and labels are limited to
256 characters. Source references follow the migration column comparator limits:
up to 100 unique path and line pairs, with paths at most 512 characters and
positive line numbers. The input is not mutated and the comparator performs no
I/O.

The result describes declared labels only. It makes no claim about stored rows,
SQL execution or data loss. The caller must establish inventory completeness,
normalization, source relevance and binding to the authorized review. Type
renames, column mapping and SQL execution are outside this helper. Provenance
sets a maximum evidence level of `static_tool`; it does not prove a tool ran or
authorize an evidence assignment.
