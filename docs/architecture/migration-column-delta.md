# Migration column delta

`compareMigrationColumns` compares caller-normalized, complete before and after
column inventories, keyed by exact, case-sensitive schema, table and column names.
It reports removed columns and nullable-to-non-nullable changes, including across
explicit column renames. It does not infer renames. Renames must remain in the same
schema and table, refer to existing endpoints, and form an unambiguous one-to-one
mapping; a target cannot also represent an unchanged column. Swaps are allowed
when both identities are explicitly mapped. Additions and relaxed nullability are
not reported. Identifiers must already reflect the database's normalization rules.

Both inventories must be complete. Incomplete, malformed, duplicate, conflicting or
oversized input throws instead of producing potentially misleading results. Each
inventory and rename list is limited to 10,000 entries, identifiers to 256 characters,
and source references to 100 paths of at most 512 characters and positive line numbers.
Diagnostics are sorted by the original column identity; source references are sorted
by path and line. The input is not mutated and the comparator performs no I/O.

The caller supplies migration source references as context for the comparison. It
must verify that they identify the relevant migration, bind the inventories and
renames to the same authorized review and head, and establish completeness and correct
normalization. The helper neither parses SQL nor authenticates these claims. Source
references are metadata and may be sensitive. Validator provenance is separate from
the diagnostic data and sets a maximum evidence level of `static_tool`; it does not
establish that a tool ran or authorize an evidence assignment. No assertion is made
about stored rows, execution, data loss or migration safety.

The DataGuard manifest already lists migration diffs as baseline evidence, but this
standalone helper is not exported or integrated. Runtime and tool-pack owners must
establish trusted provenance, pin and integrate execution, and validate the live
path. SQLFluff, sandbox execution, manifest changes and CI ingestion remain outside
this component; the issue's baseline execution criterion remains open. No live test
or CI review was performed.
