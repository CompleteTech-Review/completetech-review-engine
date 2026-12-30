# Migration partition gaps

`compareMigrationPartitionGaps` compares caller-normalized partition inventories for
retained tables and remains internal to `@ctr/evidence`. It matches exact,
case-sensitive schema and table identities, then requires the same partition key.
Partition names do not participate in coverage, so renames, splits and merges do
not create a gap when the integer values still have destinations.

Each explicit partition is one integer range with an inclusive lower endpoint and
an exclusive upper endpoint. Both endpoints must be safe JavaScript integers and
the lower endpoint must be smaller. Ranges may be negative and may touch; touching
ranges are continuous coverage. Overlap, duplicate table identities, duplicate
partition names, malformed identifiers and invalid ranges are rejected. A table
may have one explicit default partition without endpoints. A destination default
conservatively covers all prior explicit ranges. If the prior table had a default
and the destination does not, coverage outside the explicit ranges is unknown and
the result is inconclusive.

Both inventories must be complete for diagnostics. Incomplete inventories produce
an inventory-level inconclusive result. Tables with changed partition keys produce
a table-level inconclusive result. Only tables present in both inventories are
compared; removed tables are outside this helper's retained-table scope. Source
locations are caller-supplied and are retained on every gap diagnostic.

Inventories and each table's partitions are limited to 10,000 entries; identifiers
are limited to 256 characters; source references are limited to 100 unique path
and line pairs, with positive safe-integer lines and relative paths of at most 512
characters. Input arrays are not mutated and the helper performs no I/O. Provenance
sets a maximum evidence level of `static_tool`; it does not establish that a tool
ran. The helper does not parse or execute SQL, inspect stored data, or claim that
rows were lost.
